// Email notifications for the holder portal. Emails say that something happened and who did it, never file names,
// notes, share numbers or prices: those stay behind the sign-in.
//   to the company's owners and admins:  a file was sent in; someone asked to exercise
//   to the person who asked:             their file or request was answered
// Events for the same reader are held for a minute and sent as one email. A failed email is logged and never fails the
// action that caused it. EMAIL_APP_URL is the app's address for links (otherwise the first APP_ORIGIN).
import { emailConfig, sendEmail, oneLine } from './email.js';

const HOLD_MS = 60000;
const files = (n) => `${n} document${n === 1 ? '' : 's'}`;
const count = (list, s) => list.filter((e) => e.outcome === s).length;

const TEXTS = {
  received: (l, x) => [`${x.who} sent ${files(l.length)}`, `${x.who} sent ${files(l.length)} to ${x.company}.\n\nReview and accept or decline: ${x.app}/#/documents`],
  asked: (l, x) => [`${x.who} asked to exercise`, `${x.who} sent ${l.length === 1 ? 'a request' : `${l.length} requests`} to exercise equity in ${x.company}.\n\nReview: ${x.app}/#/portal`],
  reviewed: (l, x) => {
    const a = count(l, 'accepted'), d = count(l, 'declined'), parts = [a && `${files(a)} accepted`, d && `${files(d)} declined`].filter(Boolean).join(', ');
    return [`${x.company} reviewed what you sent`, `${x.company} reviewed what you sent: ${parts}.\n\nSee the details: ${x.portal}`];
  },
  answered: (l, x) => [`${x.company} answered your exercise request`, `${x.company} answered your request to exercise.\n\nSee the details: ${x.portal}`],
};

export function createNotifier(env = process.env, { send, holdMs = HOLD_MS, log = console.error } = {}) {
  const cfg = emailConfig(env); if (!cfg && !send) return null;
  const deliver = send || ((m) => sendEmail(cfg, m));
  const app = String(env.EMAIL_APP_URL || (env.APP_ORIGIN || '').split(',')[0]).trim().replace(/\/+$/, ''), portal = String(env.PORTAL_URL || app + '/portal.html').replace(/\/+$/, '');
  const held = new Map();
  const flushOne = async (key) => {
    const h = held.get(key); if (!h) return; held.delete(key); clearTimeout(h.timer);
    try {
      const [subject, text] = TEXTS[h.kind](h.events, { ...h.about, app, portal });
      for (const to of new Set(await h.to())) if (to) await deliver({ to, subject, text: text + '\n' }).catch((e) => log('[email]', h.kind, 'not sent:', e.message));
    } catch (e) { log('[email]', h.kind, 'not sent:', e.message); }
  };
  // to: () => Promise<string[]>, looked up when the email goes out
  const add = (kind, key, about, to, event = {}) => {
    key = kind + ':' + key; const h = held.get(key); if (h) { h.events.push(event); return; }
    const timer = setTimeout(() => flushOne(key), holdMs); timer.unref?.();
    held.set(key, { kind, about: { who: oneLine(about.who, 100) || 'Someone', company: oneLine(about.company, 100) || 'the company' }, to, events: [event], timer });
  };
  const admins = (accounts, companyId) => async () => (await accounts.listMembers(companyId)).filter((m) => m.role === 'owner' || m.role === 'admin').map((m) => m.email);
  return {
    uploadReceived: (accounts, company, person) => add('received', `${company.id}:${person.id}`, { who: person.name, company: company.name }, admins(accounts, company.id)),
    uploadReviewed: (company, email, outcome) => add('reviewed', `${company.id}:${email}`, { company: company.name }, async () => [email], { outcome }),
    exerciseAsked: (accounts, company, person) => add('asked', `${company.id}:${person.id}`, { who: person.name, company: company.name }, admins(accounts, company.id)),
    exerciseAnswered: (company, email) => add('answered', `${company.id}:${email}`, { company: company.name }, async () => [email]),
    flush: () => Promise.all([...held.keys()].map(flushOne)),
  };
}
let shared; // one per process, so events from both listeners are grouped together
export const sharedNotifier = (env) => (shared === undefined ? (shared = createNotifier(env)) : shared);
