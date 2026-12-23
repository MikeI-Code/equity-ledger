// @ts-check
// What a custom role is sent. The company is one record, so this builds a NEW object field by field from the
// replayed company; nothing is copied wholesale and nothing stored is filtered in place. A field that is not written
// here does not leave the server: notes, who recorded what, consents, envelopes, corrected-away values, merged
// names, extra person fields, tax numbers and the ledger itself never do.
// A role limited to departments gets totals over its own people only: a company-wide figure next to them would
// give away the rest by subtraction. It gets no certificate or award numbers either, as they count other people's.
import { deriveState, capTable, normalizeData } from '../../../src/model.js';
import { grants, inScope, isScoped } from '../../../src/accessModel.js';

/** @typedef {import('../../../src/accessModel.js').RoleDef} RoleDef */
/** @typedef {Record<string, any>} Row */

const PERSON_FIELDS = [
  'name', 'email', 'type', 'relationship', 'title', 'department', 'costCenter', 'employeeId', 'address',
];
const COMPANY_FIELDS = [
  'name', 'country', 'state', 'incorporated', 'entityType', 'address', 'phone', 'currency',
];

/** @returns {Row} the named fields that have a value */
const pick = (/** @type {Row} */ from, /** @type {string[]} */ fields) => Object.fromEntries(
  fields.filter((f) => from[f] !== undefined && from[f] !== null && from[f] !== '').map((f) => [f, from[f]]),
);

/**
 * A copy of the company with every list present, as replay needs it.
 * @param {Row | null | undefined} data
 * @returns {any}
 */
export function companyCopy(data) {
  const copy = structuredClone(data || {});
  copy.company ||= {};
  for (const list of ['stakeholders', 'classes', 'pools', 'ledger', 'fmvs']) {
    if (!Array.isArray(copy[list])) copy[list] = [];
  }
  return normalizeData(copy);
}

/** The people the role reaches, by id. */
const reached = (/** @type {Row} */ data, /** @type {RoleDef} */ role) => new Map(
  /** @type {Row[]} */ (data.stakeholders).filter((s) => inScope(role, s)).map((s) => [s.id, s]),
);

const awardRow = (/** @type {Row} */ g, /** @type {Row} */ person, /** @type {boolean} */ scoped) => ({
  id: g.id,
  holderId: g.holderId,
  holderName: person.name,
  ...(scoped ? {} : { label: g.label }),
  ...pick(g, [
    'awardType', 'date', 'strike', 'vestStart', 'months', 'cliffMonths', 'every', 'expiresOn', 'terminatedOn',
    'windowClosesOn', 'offerStatus',
  ]),
  shares: g.shares,
  vested: g.vested || 0,
  exercised: g.exercised || 0,
  outstanding: g.outstanding || 0,
  exercisable: g.exercisable || 0,
});

/** Options, units and phantom units, then restricted stock with what of it has vested. */
function awardRows(/** @type {Row} */ state, /** @type {Map<string, Row>} */ people, /** @type {boolean} */ scoped) {
  const rows = [...state.grants, ...state.phantoms]
    .filter((g) => people.has(g.holderId))
    .map((g) => awardRow(g, /** @type {Row} */ (people.get(g.holderId)), scoped));
  for (const award of state.rsaAwards) {
    const person = people.get(award.holderId);
    if (!person) continue;
    const own = /** @type {Row[]} */ (state.certs)
      .filter((c) => c.awardId === award.id && c.holderId === award.holderId);
    const sum = (/** @type {string} */ field) => own.reduce((a, c) => a + (c[field] || 0), 0);
    rows.push(awardRow({
      ...award, awardType: 'RSA', vestStart: award.restricted?.vestStart, vested: sum('vested'),
      outstanding: sum('unvested'), exercisable: 0, exercised: 0,
    }, person, scoped));
  }
  return rows;
}

/** Option draft sets whose every row is for someone the role reaches; a set with anyone else is not shown at all. */
function draftRows(/** @type {Row} */ data, /** @type {Map<string, Row>} */ people) {
  const plans = new Map(data.pools.map((/** @type {Row} */ p) => [p.id, p.name]));
  return /** @type {Row[]} */ (data.drafts || [])
    .filter((s) => s.kind === 'options' && s.status !== 'issued' && (s.rows || []).length
      && s.rows.every((/** @type {Row} */ r) => people.has(r.holderId)))
    .map((s) => ({
      id: s.id,
      name: s.name,
      status: s.status,
      rows: s.rows.map((/** @type {Row} */ r) => ({
        holderName: people.get(r.holderId)?.name,
        planName: plans.get(r.poolId) || '',
        ...pick(r, ['shares', 'strike', 'optionType', 'vestStart', 'months', 'cliffMonths', 'every']),
      })),
    }));
}

const holdingRow = (/** @type {Row} */ r, /** @type {Row} */ person) => (
  { holderName: person.name, shares: r.shares, options: r.options, fd: r.fd }
);

function capSection(/** @type {Row} */ data, /** @type {any} */ state, /** @type {Map<string, Row>} */ people,
  /** @type {boolean} */ scoped) {
  const table = capTable(/** @type {any} */ (data), state);
  const mine = /** @type {Row[]} */ (table.rows).filter((r) => people.has(r.holderId));
  const rows = mine.map((r) => holdingRow(r, /** @type {Row} */ (people.get(r.holderId))));
  if (scoped) {
    const total = (/** @type {'shares'|'options'|'fd'} */ f) => rows.reduce((a, r) => a + r[f], 0);
    return { rows, totals: { shares: total('shares'), options: total('options'), fd: total('fd') } };
  }
  return {
    rows: mine.map((r, i) => ({ ...rows[i], pctFD: r.pctFD })),
    totals: { shares: table.outstanding, options: table.optionsOut, fd: table.fullyDiluted },
    poolAvailable: table.poolAvailable,
    classes: /** @type {Row[]} */ (state.classes).map((c) => (
      { name: c.name, shares: /** @type {Row} */ (table.classTotals)[c.id] || 0 }
    )),
  };
}

/** The sections about people and their securities. */
function peopleSections(/** @type {Row} */ data, /** @type {any} */ state, /** @type {RoleDef} */ role) {
  const people = reached(data, role);
  const scoped = isScoped(role);
  /** @type {Row} */
  const out = {};
  if (grants(role, 'people', 'view')) {
    out.people = [...people.values()].map((s) => ({ id: s.id, ...pick(s, PERSON_FIELDS) }));
  } else if (grants(role, 'awards', 'change')) {
    // enough to choose who a draft is for
    out.people = [...people.values()].map((s) => ({ id: s.id, name: s.name }));
  }
  if (grants(role, 'awards', 'view')) out.awards = awardRows(state, people, scoped);
  if (grants(role, 'awards', 'change') || grants(role, 'awards', 'approve')) out.drafts = draftRows(data, people);
  if (grants(role, 'awards', 'change')) out.plans = data.pools.map((/** @type {Row} */ p) => pick(p, ['id', 'name']));
  if (grants(role, 'exercises', 'view')) {
    const holderOf = new Map(state.grants.map((/** @type {Row} */ g) => [g.id, g.holderId]));
    out.exercises = /** @type {Row[]} */ (state.exercises)
      .filter((x) => people.has(/** @type {string} */ (holderOf.get(x.grantId))))
      .map((x) => ({
        holderName: people.get(/** @type {string} */ (holderOf.get(x.grantId)))?.name,
        ...pick(x, ['date', 'units', 'strike']),
      }));
  }
  if (grants(role, 'exercises', 'change')) {
    out.exercisable = /** @type {Row[]} */ (awardRows(state, people, scoped))
      .filter((a) => ['ISO', 'NSO', 'WARRANT'].includes(a.awardType) && a.exercisable > 0)
      .map((a) => pick(a, ['id', 'holderName', 'label', 'awardType', 'date', 'exercisable']));
  }
  if (grants(role, 'captable', 'view')) out.captable = capSection(data, state, people, scoped);
  return out;
}

/** The sections about the company itself. */
function companySections(/** @type {Row} */ data, /** @type {any} */ state, /** @type {RoleDef} */ role,
  /** @type {Row[]} */ members) {
  /** @type {Row} */
  const out = {};
  if (grants(role, 'fundraising', 'view')) {
    const names = new Map(data.stakeholders.map((/** @type {Row} */ s) => [s.id, s.name]));
    out.safes = /** @type {Row[]} */ (state.safes).map((s) => ({
      holderName: names.get(s.holderId) || '',
      kind: s.kind || 'safe',
      ...pick(s, ['label', 'date', 'amount', 'cap', 'discount', 'status']),
    }));
  }
  if (grants(role, 'valuation', 'view')) {
    out.values = /** @type {Row[]} */ (data.fmvs).map((f) => pick(f, ['date', 'value', 'type', 'expiresOn']));
  }
  if (grants(role, 'settings', 'view')) out.profile = pick(data.company, COMPANY_FIELDS);
  if (grants(role, 'team', 'view')) out.team = members.map((m) => pick(m, ['name', 'email', 'role']));
  return out;
}

/**
 * The company as one custom role sees it on a day.
 * @param {Row | null | undefined} stored the decrypted company data
 * @param {RoleDef | null} role null (the definition is gone) sees only the company's name
 * @param {{today: string, companyName: string, members?: Row[]}} context
 * @returns {Row}
 */
export function buildAccessView(stored, role, { today, companyName, members = [] }) {
  const base = {
    companyName,
    asOf: today,
    role: role || { name: 'No access', permissions: {}, departments: [], costCenters: [] },
  };
  if (!role) return base;
  const data = companyCopy(stored);
  const state = deriveState(data, today);
  return {
    ...base,
    currency: data.company.currency || 'USD',
    ...peopleSections(data, state, role),
    ...companySections(data, state, role, members),
  };
}

// a spreadsheet must show text that looks like a formula as text
const cell = (/** @type {unknown} */ v) => {
  const text = String(v ?? '');
  const safe = typeof v !== 'number' && /^[=+\-@\t\r]/.test(text) ? "'" + text : text;
  return `"${safe.replace(/"/g, '""')}"`;
};

const EXPORTS = /** @type {Record<string, string>} */ ({
  people: 'People', awards: 'Awards', exercises: 'Exercises', safes: 'SAFEs and notes', values: 'Fair market values',
  team: 'Team',
});

/**
 * The lists of a view as one CSV text: it can hold nothing the view does not.
 * @param {Row} view from buildAccessView
 * @returns {string}
 */
export function viewCsv(view) {
  /** @type {[string, Row[]][]} */
  const tables = Object.entries(EXPORTS).map(([key, title]) => [title, view[key] || []]);
  if (view.captable) tables.unshift(['Cap table', view.captable.rows]);
  return tables.filter(([, rows]) => rows.length).map(([title, rows]) => {
    const heads = [...new Set(rows.flatMap((r) => Object.keys(r)))].filter((k) => k !== 'id' && k !== 'holderId');
    return [cell(title), heads.map(cell).join(','), ...rows.map((r) => heads.map((h) => cell(r[h])).join(','))]
      .join('\n');
  }).join('\n\n') + '\n';
}
