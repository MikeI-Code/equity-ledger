// Holder portal, data side. holderSnapshot() is a PURE function run in the admin's browser: it turns the
// company's data into the one holder's view that gets published to the portal server. It reads other
// people's records to compute ownership percentages, but copies none of their details into the result.
// Admin-only (it imports model.js); the holder page never loads this file, it only gets the snapshot.
import { reportingCurrency } from './currency.js';
import { scrubEins } from './docSensitive.js';
import { keptHolder, sameHolder } from './corrections.js';
import { publishIds } from './portalHolderIds.js';
import { todayLocal, deriveState, capTable, vestingSchedule, addMonths, awardTypeOf, AWARD_LABELS, elections83b, fmvAt } from './model.js';
import { multiplyMoney } from './money.js';
import { OFFER_LABELS, offerLabel } from './awardViews.js';
import { holderExtras } from './holderPublish.js';

export const SNAPSHOT_VERSION = 1;
const daysBetween = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 86400000);
const EXERCISABLE_TYPES = ['ISO', 'NSO', 'WARRANT'];
const OPEN = new Set(['sent', 'draft']);

// Is this signer the holder? By email, or by the ref the signing code gives a holder ("holder-<id>", "investor-<id>").
function isHolderSigner(s, holder) {
  if (holder.email && s.email && String(s.email).trim().toLowerCase() === holder.email.trim().toLowerCase()) return true;
  const clean = String(holder.id).replace(/[^A-Za-z0-9._:-]/g, '-').slice(0, 60);
  return s.ref === 'holder-' + clean || s.ref === 'investor-' + clean;
}

export function holderSnapshot(data, holderId, asOf = todayLocal()) {
  // an account of a merged record shows the kept record, under the account's own id
  const kept = keptHolder(data, holderId);
  const ids = sameHolder(data, holderId);
  const holder = (data.stakeholders || []).find(s => s.id === kept);
  if (!holder) throw new Error('No such stakeholder: ' + holderId);
  const state = deriveState(data, asOf);
  const cap = capTable(data, state);
  const row = cap.rows.find(r => r.holderId === kept);
  const clsName = (id) => (data.classes || []).find(c => c.id === id)?.name || '';
  const f = fmvAt(data, asOf); const fmv = f ? f.value : 0;
  const tasks = [];

  const certificates = state.certs.filter(c => c.holderId === kept).map(c => ({
    id: c.id, label: c.label, class: clsName(c.classId), shares: c.shares, price: c.price || 0, paid: multiplyMoney(c.shares, c.price || 0), date: c.date, source: c.source || '',
    ...(offerLabel(state, c) ? { offerStatus: offerLabel(state, c) } : {}),
    ...(c.restricted ? { restricted: { vested: c.vested ?? c.shares, unvested: c.unvested ?? 0, vestStart: c.restricted.vestStart, months: c.restricted.months } } : {}),
  }));

  const awards = [...state.grants, ...state.phantoms].filter(g => g.holderId === kept).map(g => {
    const type = awardTypeOf(g);
    const sched = vestingSchedule(g).map(r => ({ date: r.date, shares: r.shares, cumulative: r.cumulative, done: r.date <= asOf }));
    const next = g.terminatedOn || g.expired ? null : sched.find(r => !r.done) || null;
    const expires = g.expiresOn || (type === 'WARRANT' ? '' : addMonths(g.date, 120));
    const windowCloses = g.windowClosesOn || '';
    const exercisable = g.expired ? 0 : g.exercisable;
    // nothing can be exercised while an offer waits for its answer, but what has vested still counts as vested
    const vestedLeft = g.offerStatus === 'offered' ? Math.max(0, Math.min(g.vested - g.exercised, g.outstanding))
      : exercisable;
    const status = OFFER_LABELS[g.offerStatus] || (g.expired ? 'Expired' : g.terminatedOn ? 'Service ended' : g.outstanding <= 0 ? (g.exercised ? 'Exercised' : 'Given up') : g.vested >= g.shares ? 'Fully vested' : 'Vesting');
    if (windowCloses && exercisable > 0) tasks.push({ id: 'window-' + g.id, kind: 'exercise', date: windowCloses, title: `${g.label}: exercise window closes`, detail: `${exercisable} vested units can be exercised until ${windowCloses}; after that they lapse.` });
    else if (exercisable > 0 && expires && expires >= asOf && daysBetween(asOf, expires) <= 90) tasks.push({ id: 'expiry-' + g.id, kind: 'exercise', date: expires, title: `${g.label}: expires soon`, detail: `${exercisable} vested units can be exercised until ${expires}.` });
    return {
      id: g.id, label: g.label, type, typeLabel: AWARD_LABELS[type], granted: g.shares, vested: g.vested, exercised: g.exercised, cancelled: g.cancelled || 0, outstanding: g.outstanding,
      exercisable, unvested: Math.max(0, g.outstanding - vestedLeft), strike: g.strike || 0, costToExercise: type === 'PHANTOM' ? 0 : multiplyMoney(exercisable, g.strike || 0),
      ...(g.offerStatus ? { offer: { status: g.offerStatus, expiresOn: g.offer.expiresOn || '' } } : {}),
      date: g.date, vestStart: g.vestStart, vestEnd: addMonths(g.vestStart, g.months || 0), months: g.months || 0, cliffMonths: g.cliffMonths || 0,
      next, schedule: sched, expires, terminatedOn: g.terminatedOn || '', windowCloses, lapsed: g.windowLapsed || 0, status,
      canRequestExercise: EXERCISABLE_TYPES.includes(type) && exercisable > 0 && !g.expired
        && ['', 'accepted'].includes(g.offerStatus || ''),
    };
  });

  const safes = state.safes.filter(s => s.holderId === kept).map(s => ({ id: s.id, label: s.label, kind: s.kind === 'note' ? 'Note' : 'SAFE', amount: s.amount, cap: s.cap || 0, discount: s.discount || 0, date: s.date, maturity: s.maturity || '', status: s.status === 'outstanding' ? 'Outstanding' : 'Converted' }));

  const elections = elections83b(data, state, asOf).filter(e => e.holderId === kept && e.status !== 'not needed').map(e => ({ id: e.txId, label: e.label, date: e.date, shares: e.shares, due: e.due, daysLeft: e.daysLeft, status: e.status, filedOn: e.filedOn, tracking: e.tracking, proofSaved: e.proofSaved }));
  for (const e of elections) if (e.status === 'due') tasks.push({ id: 'e83b-' + e.id, kind: '83b', date: e.due, title: `83(b) election due for ${e.label}`, detail: `Mail it to the IRS by ${e.due} (${Math.max(0, e.daysLeft)} days left). There is no extension.` });
  for (const e of elections) if (e.status === 'missed') tasks.push({ id: 'e83b-' + e.id, kind: '83b', date: e.due, title: `83(b) election for ${e.label} is past due`, detail: `The 30-day deadline was ${e.due}. Talk to the company and your tax adviser.` });

  // signature requests where the holder is a signer; other signers are not named
  const signatures = [];
  const isAnySigner = (x) => [...ids].some(id => isHolderSigner(x, { ...holder, id }));
  for (const s of data.signatures || []) {
    const signers = (s.signers || []).map(x => ({ id: x.id, status: x.status, signedAt: x.signedAt || null, mine: isAnySigner(x), name: isAnySigner(x) ? holder.name : /company|director/i.test(x.ref || '') ? 'Company' : 'Another signer' }));
    if (!signers.some(x => x.mine)) continue;
    const open = OPEN.has(s.status);
    signatures.push({ envelopeId: s.envelopeId, title: s.title || s.docId || 'Document', status: s.status, delivery: s.delivery || 'email', sentOn: s.sentOn || '', completedOn: s.completedOn || '', signers });
    const me = signers.find(x => x.mine);
    if (open && me.status !== 'signed' && me.status !== 'declined') tasks.push({ id: 'sign-' + s.envelopeId, kind: 'sign', date: s.sentOn || asOf, title: `Sign: ${s.title || s.docId}`, detail: s.delivery === 'embedded' ? 'Use the "Sign here" button on this page.' : 'Check your email for the signing link from the company.', envelopeId: s.envelopeId, signerId: me.id, embedded: s.delivery === 'embedded' });
  }

  const documents = [
    ...certificates.map(c => ({ kind: 'Certificate', title: `Share certificate ${c.label}`, detail: `${c.shares.toLocaleString('en-US')} ${c.class} shares`, date: c.date })),
    ...awards.map(a => ({ kind: 'Grant notice', title: `${a.label} award notice`, detail: `${a.granted.toLocaleString('en-US')} ${a.typeLabel}`, date: a.date })),
    ...(data.packets || []).filter(p => ids.has(p.holderId) && !p.voided).flatMap(p => Object.entries(p.docs || {}).map(([k, d]) => ({ kind: 'Document', title: String(k), detail: d?.status || 'prepared', date: p.date || '' }))),
    ...signatures.map(s => ({ kind: 'Signed document', title: s.title, detail: s.status, date: s.completedOn || s.sentOn, envelopeId: s.status === 'completed' ? s.envelopeId : undefined })),
  ];

  const shares = row ? row.shares : 0, options = row ? row.options : 0;
  // preferred counts as the common it converts into, which is what the percentages are worked out on
  const asConverted = row ? row.fd - row.options : 0;
  tasks.sort((a, b) => a.date.localeCompare(b.date));
  return {
    version: SNAPSHOT_VERSION, asOf,
    // left out for US dollars, so that existing published pages do not change
    company: { name: data.company?.name || '', ...(reportingCurrency(data) === 'USD' ? {} : { currency: data.company.currency }) },
    holder: { id: holderId, ...(ids.size > 1 ? { includes: [...ids].sort() } : {}), name: holder.name, email: holder.email || '', relationship: holder.relationship || '' },
    ownership: { shares, options, pctOutstanding: row ? row.pctOutstanding : 0, pctFullyDiluted: row ? row.pctFD : 0, fmv, fmvDate: f ? f.date : null, sharesValueAtFmv: multiplyMoney(asConverted, fmv),
      asConverted, fullyDiluted: cap.fullyDiluted },
    certificates, awards, safes, elections83b: elections, signatures, documents, tasks,
    ...holderExtras(data, state, holder),
  };
}

// One snapshot per stakeholder invited to the portal (s.portalInvited, set by inviteHolder).
// -> [{holderId, snapshot}] ready for POST /api/portal/publish.
export function snapshotsForPublish(data, asOf, { holderIds } = {}) {
  const ids = publishIds(data, holderIds);
  // scrubEins: a last guard, so an EIN typed into free text (a task, a document title) never reaches a holder
  return ids.map(id => ({ holderId: id, snapshot: scrubEins(holderSnapshot(data, id, asOf)) }));
}
