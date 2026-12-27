// @ts-check
// What a save may do to a company's ledger. The server runs this on every write; the browser runs the same code first.
//   checkSave(previousData, nextData)  -> problems; an empty list means the save is allowed
//   checkNewCompany(data)              -> the same for data that creates a company (imports): shape only
// A save may only add entries. New entries must be well formed, and the save must not INTRODUCE a broken rule:
// everything is compared before and after, so faults already in the saved data never lock an owner out.
import { deriveState } from './model.js';
import { effectiveLedger } from './corrections.js';
import { fxProblem, currencyProblems } from './currency.js';
import { tenderProblems } from './tenderCheck.js';
import { numberedFrom } from './certNumbers.js';
import { ENTRY_RULES, FIELD_NAMES, VALUE_CHECKS, isDay, badSpans } from './ledgerRules.js';
import { limitProblems, recordDays } from './ledgerLimits.js';
import { outsideProblems } from './ledgerOutside.js';
import { conversionProblems } from './safePairs.js';
import { lockProblems } from './expenseLocks.js';
import { awardProblems } from './ledgerAwards.js';
import { conditionsFit, isConditions } from './fieldRules.js';
import { multiplyMoney } from './money.js';
import { markedFields } from './plainValues.js';

/**
 * @typedef {object} Problem
 * @property {string} code     stable, safe to log: carries no company data
 * @property {string} message  plain words for the person saving
 * @property {string} entryId  the ledger entry concerned, or ''
 */

const END = '9999-12-31';
const MAX_PROBLEMS = 20;
const RECORDS = {
  holder: ['stakeholders', 'stakeholder'], class: ['classes', 'share class'], pool: ['pools', 'equity plan'],
};
const SECURITIES = { cert: 'certificate', grant: 'grant', safe: 'SAFE or note' };

/** @typedef {import('./types.js').RawEntry} Entry */
/** @typedef {import('./types.js').RawData} Data */
/** @typedef {import('./types.js').CompanyData} CompanyData */
/** @typedef {import('./types.js').DerivedState} State */
/** @typedef {{ map: Map<string, {amount: number, problem: Problem}>,
 *   add: (key: string, p: Problem, amount?: number) => void }} Findings */
/**
 * @typedef {{ data: Data, state: State, days: import('./ledgerLimits.js').DayTotals[],
 *   clipped: import('./types.js').ReplayProblem[], entries?: Map<unknown, Entry> }} Replay
 */

/** @type {(code: string, message: string, entryId?: unknown) => Problem} */
const problem = (code, message, entryId = '') => ({ code, message, entryId: String(entryId || '') });
/** @type {(v: unknown) => any[]} */
const list = (v) => (Array.isArray(v) ? v : []);
const num = (/** @type {number} */ n) => Math.round(n).toLocaleString('en-US');
/**
 * @param {unknown} v
 * @returns {v is Record<string, any>}
 */
const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
/** Replay takes checked data; this code is what checks it, so the cast is deliberate. */
const replay = (/** @type {Data} */ data, /** @type {string} */ date,
  /** @type {import('./types.js').ReplayOptions} */ opts = {}) => (
  deriveState(/** @type {CompanyData} */ (data), date, opts)
);

/** The company with every list present, so that replay never trips on a missing one. */
const shaped = (/** @type {Data} */ data) => /** @type {Data} */ ({
  ...data, company: data?.company || {}, stakeholders: list(data?.stakeholders), classes: list(data?.classes),
  pools: list(data?.pools), ledger: list(data?.ledger), fmvs: list(data?.fmvs),
});

/**
 * JSON with sorted keys, so that two copies of an entry compare equal whatever order their keys are in.
 * @param {unknown} value
 * @returns {string}
 */
export function canonical(value) {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  if (!isObject(value)) return JSON.stringify(value) ?? 'null';
  const keys = Object.keys(value).filter((k) => value[k] !== undefined).sort();
  return '{' + keys.map((k) => JSON.stringify(k) + ':' + canonical(value[k])).join(',') + '}';
}

const describe = (/** @type {Entry} */ e) => `the ${String(e?.type || 'unknown').replace(/_/g, ' ')} entry dated ${e?.date || '(no date)'}`;

// ---------- (a) saved entries stay exactly as they were ----------
/** @type {(previous: Entry[], next: Entry[]) => Problem[]} */
function historyProblems(previous, next) {
  const out = [];
  const ids = new Set(next.map((e) => e?.id));
  for (let i = 0; i < previous.length && out.length < MAX_PROBLEMS; i += 1) {
    const before = previous[i];
    if (canonical(before) === canonical(next[i])) continue;
    const moved = next.some((e) => canonical(e) === canonical(before));
    if (moved) {
      out.push(problem('entry_moved', `Saved entries cannot be reordered: ${describe(before)} moved.`, before?.id));
    } else if (ids.has(before?.id)) {
      out.push(problem('entry_changed', `Saved entries cannot be edited: ${describe(before)} was changed. `
        + 'Add a correction instead.', before?.id));
    } else {
      out.push(problem('entry_removed', `Saved entries cannot be removed: ${describe(before)} is missing. `
        + 'Void it with a correction instead.', before?.id));
    }
    // After the first difference everything behind it is shifted; one message says what happened.
    break;
  }
  return out;
}

/**
 * Where numbering by date ends (certNumbers.js) is fixed once there are entries: moving it would renumber
 * certificates. A stored company that does not say was saved by an older version, and all of it is numbered by date.
 */
/** @type {(previous: Data, next: Data) => Problem[]} */
function numberingProblems(previous, next) {
  if (!previous.ledger.length) return [];
  const stored = previous.numberedFrom;
  const sent = next.numberedFrom;
  // the app reads a missing or unusable marker as numberedFrom() does, so that is accepted too
  if (sent === stored || sent === numberedFrom(previous)) return [];
  return [problem('numbering_changed', 'This save would renumber certificates already issued. Reload the company and '
    + 'try again.')];
}

// ---------- (b) shape of each new entry ----------
const fieldName = (/** @type {string} */ field) => (
  /** @type {Record<string, string>} */ (FIELD_NAMES)[field] || field
);

/** What an award entry's fields say together that cannot be, or ''. */
function awardFieldProblem(/** @type {Entry} */ entry) {
  if (entry.type === 'grant' && entry.conditions && isConditions(entry.conditions)
    && !conditionsFit(entry.conditions, entry.shares)) {
    return 'the performance conditions cover more units than the award.';
  }
  if (entry.type === 'grant' && entry.conditions && (entry.awardType || entry.optionType) === 'RSA') {
    return 'restricted stock cannot carry performance conditions; use stock units.';
  }
  if (entry.type === 'exercise' && entry.method === 'net') {
    if (!(entry.fmv > 0)) return 'a net exercise needs the value per share on the day.';
    if (entry.early) return 'an early exercise is paid in cash, not by withholding shares.';
  }
  return entry.type === 'cash_out' && typeof entry.units === 'number' && typeof entry.pricePerUnit === 'number'
    && Math.abs(entry.amount - multiplyMoney(entry.units, entry.pricePerUnit)) > 0.005
    ? 'the amount is not the number of units times the price.' : '';
}

/** Rules that compare one field of an entry with another. */
/** @type {(entry: Entry, label: string) => Problem[]} */
function crossProblems(entry, label) {
  const bad = (/** @type {string} */ message) => [problem('bad_value', `${label}: ${message}`, entry.id)];
  if (entry.type === 'terminate' && isDay(entry.exercisableUntil) && entry.exercisableUntil < entry.date) {
    return bad('the last day to exercise is before the departure.');
  }
  const award = awardFieldProblem(entry) || fxProblem(entry);
  if (award) return bad(award);
  if (entry.type === 'anti_dilution' && entry.priceAfter >= entry.priceBefore) {
    return bad('an anti-dilution adjustment lowers the conversion price.');
  }
  if (entry.type !== 'split') return [];
  const terms = [entry.authorizedAfter, entry.authorizedBefore, entry.parAfter, entry.parBefore];
  if (entry.classId === 'all' && terms.some((v) => v != null && typeof v !== 'object')) {
    return bad('give authorized shares and par for each share class.');
  }
  return entry.authorizedAfter != null && entry.authorizedBefore == null
    ? bad('say what was authorized before the split.') : [];
}

/** @type {(entry: Entry, label: string) => Problem[]} */
function fieldProblems(entry, label) {
  const rules = ENTRY_RULES[entry.type];
  const out = [];
  for (const [field, rule] of Object.entries(rules.fields)) {
    const optional = rule.endsWith('?');
    const check = VALUE_CHECKS[optional ? rule.slice(0, -1) : rule];
    const value = entry[field];
    const absent = value === undefined || value === null || value === '';
    const name = fieldName(field);
    if (absent) {
      if (!optional) out.push(problem('missing_field', `${label}: the ${name} is missing.`, entry.id));
    } else if (check && !check.ok(value)) {
      out.push(problem('bad_value', `${label}: the ${name} ${check.say}.`, entry.id));
    }
  }
  if (entry.tags !== undefined && !VALUE_CHECKS.tags.ok(entry.tags)) {
    out.push(problem('bad_value', `${label}: the tags ${VALUE_CHECKS.tags.say}.`, entry.id));
  }
  out.push(...crossProblems(entry, label));
  for (const field of badSpans(entry)) {
    out.push(problem('bad_value', `${label}: the ${fieldName(field)} must be between 0 and 1,200.`, entry.id));
  }
  if (rules.oneOf && !rules.oneOf.some((f) => entry[f])) {
    out.push(problem('missing_field', `${label}: it does not say what it applies to.`, entry.id));
  }
  return out;
}

/** @type {(entry: Entry, earlier: Map<string, Entry>, label: string) => Problem[]} */
function correctionProblems(entry, earlier, label) {
  const target = earlier.get(entry.targetId);
  if (!target) {
    return [problem('bad_target', `${label}: the entry it corrects is not an earlier entry in this ledger.`, entry.id)];
  }
  if (entry.action === 'void') return [];
  if (entry.action !== 'replace' || !isObject(entry.entry)) {
    return [problem('bad_value', `${label}: say whether the entry is replaced or voided.`, entry.id)];
  }
  if (target.type === 'holder_merge') {
    return [problem('bad_target', `${label}: a stakeholder merge can be voided, not replaced.`, entry.id)];
  }
  if (target.type === 'correction') {
    return correctionProblems({ ...entry.entry, id: entry.id, targetId: target.targetId }, earlier, label);
  }
  /** @type {Entry} */
  const after = { ...entry.entry, id: target.id, type: target.type };
  after.date = after.date || target.date;
  if (entry.entry.type && entry.entry.type !== target.type) {
    return [problem('bad_value', `${label}: a correction cannot change what kind of entry this is. `
      + 'Void it and record a new one.', entry.id)];
  }
  const date = isDay(after.date) ? [] : [problem('bad_date', `${label}: the new date is not a real date.`, entry.id)];
  return [...date, ...fieldProblems(after, label).map((p) => ({ ...p, entryId: entry.id }))];
}

/** @type {(entry: Entry, earlier: Map<string, Entry>) => Problem[]} */
function entryProblems(entry, earlier) {
  if (!isObject(entry)) return [problem('bad_entry', 'A new ledger entry is not readable.')];
  const label = `The new ${String(entry.type || '').replace(/_/g, ' ')} entry`;
  if (typeof entry.id !== 'string' || !entry.id) return [problem('missing_id', `${label} has no id.`)];
  if (earlier.has(entry.id)) return [problem('duplicate_id', `${label} reuses the id of another entry.`, entry.id)];
  if (typeof entry.type !== 'string' || !Object.hasOwn(ENTRY_RULES, entry.type)) {
    return [problem('unknown_type', `This save has a kind of entry ("${String(entry.type).slice(0, 40)}") that the `
      + 'server does not know. It may come from a newer version of the app: update the server, then reload.',
    entry.id)];
  }
  if (!isDay(entry.date)) return [problem('bad_date', `${label} needs a real date (YYYY-MM-DD).`, entry.id)];
  const fields = fieldProblems(entry, label);
  return entry.type === 'correction' ? [...fields, ...correctionProblems(entry, earlier, label)] : fields;
}

/** Problems with the entries that are not in the saved ledger yet (everything from `from` on). */
/** @type {(ledger: Entry[], from: number) => Problem[]} */
function shapeProblems(ledger, from) {
  const earlier = new Map();
  for (const e of ledger.slice(0, from)) if (e?.id) earlier.set(e.id, e);
  const out = [];
  for (const entry of ledger.slice(from)) {
    out.push(...entryProblems(entry, earlier));
    if (entry?.id) earlier.set(entry.id, entry);
  }
  return out;
}

// ---------- (c) references and ledger rules, compared before and after ----------
/**
 * A map of key -> {amount, problem}. A save is refused when a key is new or its amount grew.
 * @returns {Findings}
 */
function found() {
  /** @type {Findings['map']} */
  const map = new Map();
  /** @type {Findings['add']} */
  const add = (key, p, amount = 1) => {
    const known = map.get(key);
    if (amount > 0 && !(known && known.amount >= amount)) map.set(key, { amount, problem: p });
  };
  return { map, add };
}
const introduced = (/** @type {Findings} */ before, /** @type {Findings} */ after) => [...after.map]
  .filter(([key, v]) => v.amount > (before.map.get(key)?.amount || 0))
  .map(([, v]) => v.problem);

/** Plans point at a share class too, although they are not ledger entries. */
/** @type {(data: Data, classes: Set<unknown>, out: Findings) => void} */
function planClassProblems(data, classes, out) {
  for (const pool of list(data.pools)) {
    if (pool?.classId && !classes.has(pool.classId)) {
      out.add(`pool:${pool.id}:${pool.classId}`, problem('unknown_reference',
        `${pool.name} names a share class that does not exist.`));
    }
  }
}

/** Every entry that points at a stakeholder, class, plan, certificate, grant or SAFE that is not there. */
/** @type {(data: Data, state: State | undefined) => Findings} */
function referenceProblems(data, state) {
  const out = found();
  /** @type {Record<string, Set<unknown>>} */
  const known = {
    cert: new Set(state?.allCerts.map((c) => c.id)),
    grant: new Set(state && [...state.grants, ...state.phantoms, ...state.rsaAwards].map((g) => g.id)),
    safe: new Set(state?.safes.map((s) => s.id)),
  };
  for (const [kind, [key]] of Object.entries(RECORDS)) known[kind] = new Set(list(data[key]).map((r) => r?.id));
  planClassProblems(data, known.class, out);
  for (const e of effectiveLedger(data)) {
    const fields = ENTRY_RULES[String(e?.type)]?.fields;
    if (!fields) continue;
    for (const [field, rule] of Object.entries(fields)) {
      const named = rule.replace('?', '');
      const id = e[field];
      if (named === 'classOrAll' && id === 'all') continue;
      const kind = named === 'classOrAll' ? 'class' : named;
      // Certificates, grants and SAFEs can only be checked when the ledger could be replayed.
      if (!id || !known[kind] || (Object.hasOwn(SECURITIES, kind) && !state) || known[kind].has(id)) continue;
      const what = /** @type {Record<string, string[]>} */ (RECORDS)[kind]?.[1]
        || /** @type {Record<string, string>} */ (SECURITIES)[kind];
      out.add(`${e.id}:${field}:${id}`, problem('unknown_reference',
        `${describe(e)[0].toUpperCase() + describe(e).slice(1)} names a ${what} that does not exist.`, e.id));
    }
  }
  return out;
}

/** @type {Record<string, (n: number, e: {date: string}) => string>} */
const CLIPPED = {
  exercise_over: (n, e) => `More is exercised than can be on ${e.date}: ${num(n)} too many.`,
  exercise_lapsed: (n, e) => `The exercise dated ${e.date} is after the award expired.`,
  exercise_window: (n, e) => `The exercise dated ${e.date} is after the exercise window closed: ${num(n)} units had `
    + 'lapsed. To allow it, correct the departure and give a later last day to exercise.',
  forfeit_lapsed: (n, e) => `The award given up on ${e.date} includes ${num(n)} units that had already lapsed.`,
  terminate_again: (n, e) => `The departure dated ${e.date} would reopen an exercise window: service already ended. `
    + 'Correct the earlier departure instead.',
  reprice_unavailable: (n, e) => `The grant repriced on ${e.date} has no price or nothing left on that date.`,
  convert_unavailable: (n, e) => `The conversion dated ${e.date} needs preferred shares that are outstanding, not `
    + 'subject to vesting and enough for it, and a common class to convert into.',
  exercise_no_value: (n, e) => `The exercise dated ${e.date} needs a value per share: none is on record for that date.`,
  transfer_over: (n, e) => `The transfer dated ${e.date} moves more shares than the certificate holds on that date.`,
  cancel_unavailable: (n, e) => `The certificate cancelled on ${e.date} is not outstanding on that date.`,
  repurchase_over: (n, e) => `The repurchase dated ${e.date} buys back more than the unvested shares.`,
  repurchase_held: (n, e) => `The shares cannot be repurchased on ${e.date}: they are held after the departure.`,
  settle_over: (n, e) => `The settlement dated ${e.date} is for more units than have vested and remain.`,
  forfeit_over: (n, e) => `The award given up on ${e.date} is more than is outstanding.`,
  exercise_net: (n, e) => `The net exercise dated ${e.date} cannot be done: the value per share must be above the `
    + 'exercise price, something must be left to issue, and the shares withheld must add up.',
  cash_out_over: (n, e) => `The cash-out dated ${e.date} is for ${num(n)} more units than have vested and remain.`,
  performance_unavailable: (n, e) => `The performance result dated ${e.date} cannot be recorded: the condition is not `
    + 'on the award, already has a result, has been cancelled, or the percentage is outside its range.',
  offer_closed: (n, e) => `The offer change dated ${e.date} cannot be made: the offer is not open.`,
  offer_open: (n, e) => `The award acted on on ${e.date} has not been accepted.`,
  phantom_shares: (n, e) => `Phantom units are paid in cash, so the exercise dated ${e.date} cannot be recorded.`,
  approval_unavailable: (n, e) => `The approval dated ${e.date} names no award made by then.`,
  adjust_unavailable: (n, e) => `The anti-dilution adjustment dated ${e.date} needs a preferred class with an issue `
    + 'price.',
  safe_unavailable: (n, e) => `The SAFE or note changed on ${e.date} is not outstanding on that date.`,
};

/** @type {(data: Data) => Replay | null} */
function replayAll(data) {
  /** @type {import('./types.js').ReplayProblem[]} */
  const clipped = [];
  /** @type {import('./ledgerLimits.js').DayTotals[]} */
  const days = [];
  try {
    return { data, state: replay(data, END, { problems: clipped, onDay: recordDays(days) }), clipped, days };
  } catch {
    return null;
  }
}

/** Replay problems (more exercised or transferred than there is), keyed by entry. */
function clippedFindings(/** @type {Replay} */ r) {
  const out = found();
  for (const c of r.clipped) {
    const e = r.entries?.get(c.entryId);
    const entry = { date: String(e?.date || '') };
    // the date and security are part of the key: a correction that moves a fault elsewhere makes a new one
    const key = `${c.code}:${c.entryId}:${e?.grantId || e?.certId || e?.safeId || ''}:${entry.date}`;
    out.add(key, problem(c.code, CLIPPED[c.code](c.amount, entry), c.entryId), c.amount);
  }
  return out;
}

/** @type {(previous: Data, next: Data) => Problem[]} */
function ruleProblems(previous, next) {
  const before = replayAll(previous);
  const after = replayAll(next);
  const references = [
    ...introduced(referenceProblems(previous, before?.state), referenceProblems(next, after?.state)),
    ...outsideProblems(previous, next, before?.state), ...conversionProblems(previous, next),
    ...awardProblems(previous, next), ...lockProblems(previous, next),
  ];
  if (!after) {
    if (references.length || !before) return references;
    return [problem('unreadable', 'The company could not be calculated from these records.')];
  }
  if (!before) return references;
  const entriesOf = (/** @type {Data} */ data) => new Map(effectiveLedger(data).map((e) => [e.id, e]));
  before.entries = entriesOf(previous);
  after.entries = entriesOf(next);
  const clipped = introduced(clippedFindings(before), clippedFindings(after));
  // only what the replay could not see for itself, so that one departure is not refused twice
  const reopened = clipped.some((p) => p.code === 'terminate_again')
    ? [] : reopenedProblems(previous, next, { before: before.state, after: after.state });
  const classOf = new Map(after.state.allCerts.map((c) => [c.id, c.classId]));
  return [...references, ...clipped, ...reopened, ...limitProblems(before, after),
    ...tenderProblems(previous, next, classOf)];
}

/** The last day an award can be exercised, as far as its departure and expiry say. */
const lastDayOf = (/** @type {{ windowClosesOn?: string, expiresOn?: string }} */ g) => (
  g.windowClosesOn || g.expiresOn || END
);

/**
 * A second departure must not reopen a window, however it is dated. One dated before the saved departure is replayed
 * first, and the saved one (naming the holder, not the grant) then passes the award by without noting anything.
 * @param {any} previous
 * @param {any} next
 * @param {{ before: any, after: any }} states
 * @returns {any[]}
 */
function reopenedProblems(previous, next, { before, after }) {
  const added = next.ledger.slice(previous.ledger.length).filter((/** @type {any} */ e) => e.type === 'terminate');
  if (!added.length || !before.grants.some((/** @type {any} */ g) => g.terminatedOn)) return [];
  const ids = new Set(added.map((/** @type {any} */ e) => e.id));
  // what the save says without its new departures, corrections included
  const rest = next.ledger.filter((/** @type {any} */ e) => !ids.has(e.id));
  const without = replay({ ...next, ledger: rest }, END);
  const now = new Map(after.grants.map((/** @type {any} */ g) => [g.id, g]));
  const reopened = without.grants.find((/** @type {any} */ g) => (
    g.terminatedOn && lastDayOf(now.get(g.id) || g) > lastDayOf(g)
  ));
  if (!reopened) return [];
  const about = (/** @type {any} */ e) => e.grantId === reopened.id || e.holderId === reopened.holderId;
  const entry = added.find(about) || added[0];
  return [problem('terminate_again', CLIPPED.terminate_again(1, { date: String(entry.date) }), entry.id)];
}

// ---------- entry points ----------
/** @type {(data: unknown) => Problem[]} */
function containerProblems(data) {
  if (!isObject(data)) return [problem('bad_data', 'Company data must be an object.')];
  const lists = ['ledger', 'stakeholders', 'classes', 'pools'];
  const bad = lists.filter((k) => data[k] !== undefined && !Array.isArray(data[k]));
  return bad.map((k) => problem('bad_data', `"${k}" must be a list.`));
}

/** @type {(previous: unknown, next: unknown) => Problem[]} */
const markupProblems = (previous, next) => markedFields(previous, next).slice(0, MAX_PROBLEMS).map((field) => (
  problem('bad_value', 'An id, date, amount or choice holds characters that do not belong there '
    + `("${field.slice(0, 40)}").`)));

/**
 * Data that creates a company (an import, or moving in from the browser-only version). Entries must be readable and of
 * a known type; broken rules are left to the health checks, as they are today, so an old file is never turned away.
 * @param {Data|null|undefined} data
 * @returns {Problem[]}
 */
export function checkNewCompany(data) {
  if (data === null || data === undefined) return [];
  const container = containerProblems(data);
  if (container.length) return container;
  const out = markupProblems(null, data);
  for (const e of list(data.ledger)) {
    if (!isObject(e)) out.push(problem('bad_entry', 'A ledger entry is not readable.'));
    else if (typeof e.type !== 'string' || !Object.hasOwn(ENTRY_RULES, e.type)) {
      out.push(problem('unknown_type', `The file has a kind of entry ("${String(e.type).slice(0, 40)}") `
        + 'that the server does not know. It may come from a newer version of the app.', e.id));
    } else if (!isDay(e.date)) out.push(problem('bad_date', `${describe(e)} does not have a real date.`, e.id));
    else if (badSpans(e).length) {
      out.push(problem('bad_value', `${describe(e)} has a vesting length outside 0 to 1,200 months.`, e.id));
    }
  }
  return out.slice(0, MAX_PROBLEMS);
}

/**
 * Whether saving nextData over previousData is allowed.
 * @param {Data|null|undefined} previousData what is stored now (null: nothing has been stored yet)
 * @param {Data|null|undefined} nextData what is being saved
 * @returns {Problem[]} empty when the save is allowed
 */
export function checkSave(previousData, nextData) {
  if (previousData === null || previousData === undefined) return checkNewCompany(nextData);
  const saved = list(previousData.ledger);
  if (nextData === null || nextData === undefined) {
    return saved.length ? [problem('entry_removed', 'A save cannot clear the ledger. An owner can clear the company '
      + 'from the Settings page.')] : [];
  }
  const container = [...containerProblems(nextData), ...markupProblems(previousData, nextData)];
  if (container.length) return container;
  const previous = shaped(previousData);
  let next = shaped(nextData);
  const history = [...historyProblems(previous.ledger, next.ledger), ...numberingProblems(previous, next)];
  if (history.length) return history;
  // a client that leaves the marker out of both is read the way the stored company is
  if (previous.ledger.length && next.numberedFrom === undefined) {
    next = { ...next, numberedFrom: previous.ledger.length };
  }
  const shape = shapeProblems(next.ledger, previous.ledger.length);
  if (shape.length) return shape.slice(0, MAX_PROBLEMS);
  const currency = currencyProblems(previous, next);
  return currency.length ? currency : ruleProblems(previous, next).slice(0, MAX_PROBLEMS);
}

/**
 * The problems a new entry (for example a correction) would cause, without saving anything.
 * @param {Data} data the company as it stands
 * @param {Entry[]} entries entries that would be added
 * @returns {Problem[]}
 */
export const previewEntries = (data, entries) => (
  checkSave(data, { ...data, ledger: [...list(data.ledger), ...entries] })
);
