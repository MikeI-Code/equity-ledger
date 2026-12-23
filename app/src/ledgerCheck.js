// @ts-check
// What a save may do to a company's ledger. The server runs this on every write; the browser runs the same code first.
//   checkSave(previousData, nextData)  -> problems; an empty list means the save is allowed
//   checkNewCompany(data)              -> the same for data that creates a company (imports): shape only
// A save may only add entries. New entries must be well formed, and the save must not INTRODUCE a broken rule:
// everything is compared before and after, so faults already in the saved data never lock an owner out.
import { deriveState } from './model.js';
import { effectiveLedger } from './corrections.js';
import { ENTRY_RULES, FIELD_NAMES, VALUE_CHECKS, isDay, badSpans } from './ledgerRules.js';

/**
 * @typedef {object} Problem
 * @property {string} code     stable, safe to log: carries no company data
 * @property {string} message  plain words for the person saving
 * @property {string} entryId  the ledger entry concerned, or ''
 */

const END = '9999-12-31';
const MAX_PROBLEMS = 20;
// Each date checked is a replay of the whole ledger, twice, so a very large import is checked on a spread of them.
const MAX_DATES = 60;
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
/** @typedef {{ state: State, clipped: import('./types.js').ReplayProblem[], dates?: Map<string, string> }} Replay */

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
const shaped = (/** @type {Data} */ data) => ({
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

// ---------- (b) shape of each new entry ----------
const fieldName = (/** @type {string} */ field) => (
  /** @type {Record<string, string>} */ (FIELD_NAMES)[field] || field
);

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
  if (!Object.hasOwn(ENTRY_RULES, entry.type)) {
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

/** Every entry that points at a stakeholder, class, plan, certificate, grant or SAFE that is not there. */
/** @type {(data: Data, state: State | undefined) => Findings} */
function referenceProblems(data, state) {
  const out = found();
  /** @type {Record<string, Set<unknown>>} */
  const known = {
    cert: new Set(state?.allCerts.map((c) => c.id)), grant: new Set(state?.grants.map((g) => g.id)),
    safe: new Set(state?.safes.map((s) => s.id)),
  };
  for (const [kind, [key]] of Object.entries(RECORDS)) known[kind] = new Set(list(data[key]).map((r) => r?.id));
  for (const e of effectiveLedger(data)) {
    const fields = ENTRY_RULES[String(e?.type)]?.fields;
    if (!fields) continue;
    for (const [field, rule] of Object.entries(fields)) {
      const kind = rule.replace('?', '');
      const id = e[field];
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
  exercise_no_value: (n, e) => `The exercise dated ${e.date} needs a value per share: none is on record for that date.`,
  transfer_over: (n, e) => `The transfer dated ${e.date} moves more shares than the certificate holds on that date.`,
  cancel_unavailable: (n, e) => `The certificate cancelled on ${e.date} is not outstanding on that date.`,
  repurchase_over: (n, e) => `The repurchase dated ${e.date} buys back more than the unvested shares.`,
  repurchase_held: (n, e) => `The shares cannot be repurchased on ${e.date}: they are held after the departure.`,
  settle_over: (n, e) => `The settlement dated ${e.date} is for more units than have vested and remain.`,
  forfeit_over: (n, e) => `The award given up on ${e.date} is more than is outstanding.`,
  safe_unavailable: (n, e) => `The SAFE or note changed on ${e.date} is not outstanding on that date.`,
};

/** Shares issued in each class (and plan reserve not yet used) at the end of the ledger or on a date. */
/** @type {(state: State, classId: string) => {issued: number, reserved: number}} */
function classUse(state, classId) {
  const issued = state.certs.filter((c) => c.classId === classId).reduce((a, c) => a + c.shares, 0);
  const pools = new Set(state.pools.filter((p) => p.classId === classId).map((p) => p.id));
  const reserved = state.pools.filter((p) => pools.has(p.id)).reduce((a, p) => a + p.reservedTotal, 0)
    - state.grants.filter((g) => pools.has(g.poolId)).reduce((a, g) => a + g.exercised, 0);
  return { issued, reserved };
}

/** Over-issue and over-grant on each of the given dates. */
/** @type {(data: Data, out: Findings, dates: string[], replayOn: (date: string) => State) => void} */
function limitProblems(data, out, dates, replayOn) {
  const reserveFrom = new Map();
  for (const e of effectiveLedger(data)) {
    const later = e.date > (reserveFrom.get(e.poolId) || '');
    if (e.type === 'pool' && e.shares > 0 && later) reserveFrom.set(e.poolId, e.date);
  }
  for (const date of dates) {
    const state = replayOn(date);
    for (const cls of data.classes) {
      const authorized = Number(cls.authorized);
      if (!Number.isFinite(authorized)) continue;
      const { issued } = classUse(state, cls.id);
      const message = `${cls.name}: ${num(issued)} shares would be issued but only ${num(authorized)} are authorized.`;
      out.add(`authorized:${cls.id}:${date}`, problem('over_authorized', message), issued - authorized);
    }
    for (const p of state.pools) {
      // Before the last reserve increase a plan can look short only because of the order things were typed in.
      if (date < (reserveFrom.get(p.id) || '')) continue;
      out.add(`pool:${p.id}:${date}`, problem('over_pool',
        `${p.name}: grants would exceed the plan reserve by ${num(-p.available)}.`), -p.available);
    }
  }
}

/** The issue form's rule: a new issue may not eat into the plan reserve. Raising a reserve only warns. */
/** @type {(next: Data, added: Entry[], before: State, after: State) => Problem[]} */
function reserveProblems(next, added, before, after) {
  const out = [];
  const issuing = new Set(added.filter((e) => e.type === 'issue').map((e) => e.classId));
  for (const cls of next.classes) {
    if (!issuing.has(cls.id) || !Number.isFinite(Number(cls.authorized))) continue;
    const excess = (/** @type {State} */ state) => {
      const { issued, reserved } = classUse(state, cls.id);
      return Math.max(0, issued + reserved - Number(cls.authorized));
    };
    const more = excess(after) - excess(before);
    if (more > 0) {
      out.push(problem('over_reserved', `${cls.name}: not enough authorized shares are left after the plan reserve `
        + `(${num(more)} short).`));
    }
  }
  return out;
}

/** The end of the ledger, and the dates of the new entries (spread evenly from first to last when there are many). */
/** @type {(added: Entry[]) => string[]} */
function checkedDates(added) {
  const all = [...new Set(added.map((e) => e.entry?.date || e.date).filter(isDay))].sort();
  const step = (all.length - 1) / (MAX_DATES - 1);
  const some = all.length <= MAX_DATES ? all : Array.from({ length: MAX_DATES }, (_, i) => all[Math.round(i * step)]);
  return [END, ...some];
}

/** Replays a company once per date. */
function replayer(/** @type {Data} */ data) {
  const seen = new Map();
  return (/** @type {string} */ date) => {
    if (!seen.has(date)) seen.set(date, replay(data, date));
    return seen.get(date);
  };
}

/** @type {(data: Data) => Replay | null} */
function replayAll(data) {
  /** @type {import('./types.js').ReplayProblem[]} */
  const clipped = [];
  try {
    return { state: replay(data, END, { problems: clipped }), clipped };
  } catch {
    return null;
  }
}

/** @type {(previous: Data, next: Data, added: Entry[]) => Problem[]} */
function ruleProblems(previous, next, added) {
  const before = replayAll(previous);
  const after = replayAll(next);
  const references = introduced(referenceProblems(previous, before?.state), referenceProblems(next, after?.state));
  if (!after) {
    if (references.length || !before) return references;
    return [problem('unreadable', 'The company could not be calculated from these records.')];
  }
  if (!before) return references;
  const clippedMap = (/** @type {Replay} */ r) => {
    const out = found();
    for (const c of r.clipped) {
      const entry = { date: r.dates?.get(c.entryId) || '' };
      out.add(`${c.code}:${c.entryId}`, problem(c.code, CLIPPED[c.code](c.amount, entry), c.entryId), c.amount);
    }
    return out;
  };
  const datesOf = (/** @type {Data} */ data) => new Map(effectiveLedger(data).map((e) => [e.id, e.date]));
  before.dates = datesOf(previous);
  after.dates = datesOf(next);
  const dates = checkedDates(added);
  const limitsBefore = found();
  const limitsAfter = found();
  limitProblems(previous, limitsBefore, dates, replayer(previous));
  limitProblems(next, limitsAfter, dates, replayer(next));
  // The same shortfall seen on several dates is one message.
  const limits = [...new Map(introduced(limitsBefore, limitsAfter).map((p) => [p.code + p.message, p])).values()];
  return [...references, ...introduced(clippedMap(before), clippedMap(after)), ...limits,
    ...reserveProblems(next, added, before.state, after.state)];
}

// ---------- entry points ----------
/** @type {(data: unknown) => Problem[]} */
function containerProblems(data) {
  if (!isObject(data)) return [problem('bad_data', 'Company data must be an object.')];
  const lists = ['ledger', 'stakeholders', 'classes', 'pools'];
  const bad = lists.filter((k) => data[k] !== undefined && !Array.isArray(data[k]));
  return bad.map((k) => problem('bad_data', `"${k}" must be a list.`));
}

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
  const out = [];
  for (const e of list(data.ledger)) {
    if (!isObject(e)) out.push(problem('bad_entry', 'A ledger entry is not readable.'));
    else if (!Object.hasOwn(ENTRY_RULES, e.type)) {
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
  const container = containerProblems(nextData);
  if (container.length) return container;
  const previous = shaped(previousData);
  const next = shaped(nextData);
  const history = historyProblems(previous.ledger, next.ledger);
  if (history.length) return history;
  const added = next.ledger.slice(previous.ledger.length);
  const shape = shapeProblems(next.ledger, previous.ledger.length);
  if (shape.length) return shape.slice(0, MAX_PROBLEMS);
  return ruleProblems(previous, next, added).slice(0, MAX_PROBLEMS);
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
