// Daily reminder emails, checked inside the server process shortly after start and then hourly (see PORTAL.md).
//   ready   equity in waiting whose waiting period is over, once
//   83b     restricted shares (or a co-founder purchase not yet in the ledger) with no election recorded:
//           when first seen, 14 days and 3 days before the deadline
//   backup  BACKUP_MARKER_FILE is missing or older than 30 hours: once a day, then once when it recovers
// The first two go to each company's owners and admins, the backup ones to the owners of the first company.
// Whatever is still open is emailed at the first check too; what is over (filed, issued, past its deadline) never is.
// Each person's email is claimed in reminders_sent before it is sent and marked once it has been. A failed send releases
// the claim; a claim left unsent (a killed process) is taken again after 10 minutes. So an email is not repeated once a
// send has succeeded, and one whose outcome is unknown may be sent again.
// Company data is only read, never written. "Today" is todayLocal(): the calendar day in the server process's time zone
// (TZ). Nothing happens while email is off.
import { statSync } from 'node:fs';
import { deriveState, promisedEquity, elections83b, packetStatus, todayLocal } from '../../src/model.js';
import { createAccountStore } from './accounts/store.js';
import { loadKeys, decryptJson } from './accounts/datakey.js';
import { sharedNotifier, membersWith } from './notify.js';

const HOUR = 3600000;
const LATE_MS = 30 * HOUR;
const LEASE_MS = 10 * 60000; // far longer than one send can take (email.js gives up after 10 s)

// The reminder rows, and the list of all companies, which the account store has no method for.
// A row is [companyId, kind, subject, stage, recipient]; it is claimed first and marked sent afterwards.
// claim() -> 'taken' (ours to send), 'sent', or 'busy' (someone else claimed it less than LEASE_MS ago).
export function reminderState(store) {
  if (typeof store.q === 'function') { // Postgres
    const where = 'company_id=$1 AND kind=$2 AND subject=$3 AND stage=$4 AND recipient=$5';
    const insert = 'INSERT INTO reminders_sent (company_id, kind, subject, stage, recipient, claimed_at, sent_at) VALUES ($1,$2,$3,$4,$5,';
    const conflict = ' ON CONFLICT (company_id, kind, subject, stage, recipient) DO UPDATE SET ';
    const isSent = async (k) => (await store.q('SELECT 1 FROM reminders_sent WHERE ' + where + ' AND sent_at IS NOT NULL', k)).rows.length > 0;
    return {
      companies: async () => (await store.q('SELECT id, name FROM companies ORDER BY created_at')).rows,
      claim: async (k, at) => {
        const taken = (await store.q(insert + '$6,NULL)' + conflict + 'claimed_at=EXCLUDED.claimed_at WHERE reminders_sent.sent_at IS NULL AND reminders_sent.claimed_at <= $7',
          [...k, new Date(at), new Date(at - LEASE_MS)])).rowCount === 1;
        return taken ? 'taken' : (await isSent(k)) ? 'sent' : 'busy';
      },
      sent: async (k, at) => { await store.q(insert + '$6,$6)' + conflict + 'sent_at=EXCLUDED.sent_at', [...k, new Date(at)]); },
      release: async (k) => { await store.q('DELETE FROM reminders_sent WHERE ' + where + ' AND sent_at IS NULL', k); },
      isSent,
      latestSent: async (companyId, kind, subject) => (await store.q("SELECT max(stage) AS s FROM reminders_sent WHERE company_id=$1 AND kind=$2 AND subject=$3 AND recipient<>'' AND sent_at IS NOT NULL", [companyId, kind, subject])).rows[0]?.s || null,
    };
  }
  // memory and JSON file stores: checked and written in one synchronous step
  const rows = () => (store.d.reminders ||= {});
  const row = (k) => rows()[JSON.stringify(k)];
  const put = (k, v) => { rows()[JSON.stringify(k)] = v; store._changed(); };
  return {
    companies: async () => Object.values(store.d.companies).sort((a, b) => a.createdAt - b.createdAt),
    claim: async (k, at) => {
      const r = row(k);
      if (r?.sentAt) return 'sent';
      if (r && r.claimedAt > at - LEASE_MS) return 'busy';
      put(k, { claimedAt: at }); return 'taken';
    },
    sent: async (k, at) => put(k, { claimedAt: at, sentAt: at }),
    release: async (k) => { if (row(k) && !row(k).sentAt) { delete rows()[JSON.stringify(k)]; store._changed(); } },
    isSent: async (k) => !!row(k)?.sentAt,
    latestSent: async (companyId, kind, subject) => Object.entries(rows()).filter(([, v]) => v.sentAt).map(([k]) => JSON.parse(k))
      .filter((k) => k[0] === companyId && k[1] === kind && k[2] === subject && k[4] !== '').map((k) => k[3]).sort().pop() || null,
  };
}

const isDay = (s) => /^\d{4}-\d{2}-\d{2}$/.test(s || '');
const nameOf = (data, id) => (data.stakeholders || []).find((s) => s.id === id)?.name || 'Unknown';

// A certificate that was cancelled, or bought back in full. After a partial buy-back the rest is a new certificate
// named after the repurchase, and the election for the original purchase still matters.
function gone(state, cert) {
  if (cert.status === 'cancelled') return true;
  if (cert.status !== 'repurchased') return false;
  const bought = state.repurchases.find((r) => r.certId === cert.id), rest = bought && state.allCerts.find((c) => c.id === bought.id + '_r');
  return !rest || gone(state, rest);
}

// What is due today. `subject` is what one reminder is claimed for.
function readyItems(data, today) {
  const promised = (data.promised || []).filter((p) => isDay(p.agreedOn));
  return promisedEquity({ ...data, promised }, today).filter((p) => p.status === 'ready')
    .map((p) => ({ subject: p.id, stage: p.eligibleOn, mail: 'ready', holderId: p.holderId, who: nameOf(data, p.holderId), date: p.eligibleOn }));
}
// Only the most urgent stage that has been reached.
const stageOf = (daysLeft) => (daysLeft <= 3 ? 'd3' : daysLeft <= 14 ? 'd14' : 'issued');
function electionItems(data, today) {
  if (!data.ledger?.length) return [];
  const state = deriveState(data, today);
  return elections83b(data, state, today).filter((r) => {
    if (r.status !== 'due') return false; // filed, not needed, or the deadline is past
    const cert = state.allCerts.find((c) => c.id === r.txId);
    return !cert || !gone(state, cert);
  }).map((r) => ({
    subject: r.packetId || r.txId, // the packet's id, so issuing a packet's shares does not send its stage again
    stage: stageOf(r.daysLeft), mail: r.manual ? 'electionTracked' : 'election', holderId: r.holderId, who: nameOf(data, r.holderId), date: r.due,
  }));
}
// A co-founder purchase whose shares are not in the ledger yet: the 30 days run from its purchase date all the same.
function packetItems(data, today) {
  return (data.packets || []).filter((p) => !p.txId && isDay(p.date) && p.date <= today).flatMap((p) => {
    const s = packetStatus(p, today);
    return s.election !== 'due' ? [] : [{ subject: p.id, stage: stageOf(s.daysLeft), mail: 'electionPacket', holderId: p.holderId, who: nameOf(data, p.holderId), date: s.due83b,
      link: '#/cofounder/' + encodeURIComponent(p.id) }];
  });
}

// One check of everything. `notify` is a notifier from notify.js; `store` an account store.
export async function runReminders({ store, notify, env = process.env, now = Date.now(), log = console.error, stopped = () => false }) {
  if (!notify) return;
  const state = reminderState(store), today = todayLocal(new Date(now));
  const started = Date.now(), clock = () => now + (Date.now() - started); // claim times move on during a long check
  const why = (e) => e?.code || e?.name || 'error'; // never the message: it can quote company data

  // One email per person for `subjects` (several when the emails would read the same). The row with recipient '' is
  // written only once everyone has it, so whoever was not reached is tried again.
  async function deliver(companyId, kind, { subjects, stage, mail }, people, about) {
    const key = (subject, to) => [companyId, kind, subject, stage, to];
    const open = [];
    for (const s of [...subjects].sort()) if (!(await state.isSent(key(s, '')))) open.push(s);
    if (!open.length || !people.length) return;
    let all = true;
    for (const m of people) {
      if (stopped()) return;
      const mine = [];
      for (const s of open) {
        const got = await state.claim(key(s, m.userId), clock());
        if (got === 'taken') mine.push(s);
        if (got !== 'busy') continue;
        all = false; // another check is sending this person the same email: leave all of it to that one
        for (const x of mine.splice(0)) await state.release(key(x, m.userId));
        break;
      }
      if (!mine.length) continue;
      try { await notify.remind(mail, m.email, about); }
      catch (e) {
        all = false; log('[reminders]', companyId, kind, 'not sent:', e.message);
        for (const s of mine) await state.release(key(s, m.userId)).catch((x) => log('[reminders]', companyId, kind, 'claim kept:', why(x)));
        continue;
      }
      for (const s of mine) await state.sent(key(s, m.userId), clock()); // if this fails the claim stays until it lapses
    }
    if (all) for (const s of open) await state.sent(key(s, ''), clock());
  }

  async function company(c) {
    const rec = await store.getData(c.id); if (!rec) return;
    const data = decryptJson(loadKeys(env), c.id, rec) || {};
    let people;
    // Each on its own, so one that cannot be checked does not hold back the others.
    for (const [kind, find] of [['ready', readyItems], ['83b', electionItems], ['83b', packetItems]]) {
      try {
        const groups = new Map();
        for (const item of find(data, today)) {
          const same = JSON.stringify([item.mail, item.holderId, item.date, item.stage, item.link]);
          if (!groups.has(same)) groups.set(same, { ...item, subjects: [] });
          groups.get(same).subjects.push(item.subject);
        }
        for (const g of groups.values()) {
          people ||= await membersWith(store, c.id, ['owner', 'admin']);
          await deliver(c.id, kind, g, people, { who: g.who, date: g.date, link: g.link, company: c.name });
        }
      } catch (e) { log('[reminders]', c.id, kind, 'could not be checked:', why(e)); }
    }
  }

  async function backup() {
    const file = String(env.BACKUP_MARKER_FILE || '').trim(); if (!file) return;
    const id = await store.firstCompanyId(); if (!id) return;
    let at = null; try { at = statSync(file).mtimeMs; } catch { /* missing or unreadable: late */ }
    const date = at == null ? '' : todayLocal(new Date(at));
    let item;
    if (at == null || now - at > LATE_MS) item = { subjects: ['late'], stage: today, mail: 'backupLate' };
    else {
      const late = await state.latestSent(id, 'backup', 'late'); if (!late) return;
      item = { subjects: ['ok'], stage: late, mail: 'backupOk' };
    }
    await deliver(id, 'backup', item, await membersWith(store, id, ['owner']), { date });
  }

  await backup().catch((e) => log('[reminders] backup check failed:', why(e)));
  for (const c of await state.companies()) {
    if (stopped()) return;
    await company(c).catch((e) => log('[reminders]', c.id, 'skipped:', why(e)));
  }
}

// -> { stop() }. stop() cancels the timers and resolves when a check under way has finished its current send.
// `also` is another check run after this one on the same timer (notices/job.js).
export function startReminders(env = process.env, { notify = sharedNotifier(env), store, firstMs = 30000, everyMs = HOUR, log = console.error, also } = {}) {
  let running = null, stopping = false;
  const check = () => {
    if (running || stopping || !notify) return running;
    running = (async () => runReminders({ store: store || await createAccountStore(env), notify, env, log, stopped: () => stopping }))()
      .then(() => also?.())
      .catch((e) => log('[reminders] check failed:', e?.code || e?.name || 'error'))
      .finally(() => { running = null; });
    return running;
  };
  const timers = notify ? [setTimeout(check, firstMs), setInterval(check, everyMs)] : [];
  for (const t of timers) t.unref?.();
  return { stop: async () => { stopping = true; for (const t of timers) clearTimeout(t); await running; } };
}
