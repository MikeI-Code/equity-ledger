// @ts-check
// The narrow changes a custom role may save. Each takes the whole stored company, checks that what it touches is
// someone the role reaches, and returns the whole company with that one change made. Only the fields named here are
// read from the request; ids, authors and times are the server's. ledgerWrites.js then runs the save check and the
// compare-and-set on the result, as for any save.
// Refusals say nothing about the rest of the company: a person or award out of reach is answered like one that does
// not exist, and no message quotes a balance, a limit or a name.
import { AccountError } from './service.js';
import { newId } from '../portal/crypto.js';
import { checkDraftSet, deriveState } from '../../../src/model.js';
import { isDay } from '../../../src/ledgerRules.js';
import { numberedFrom } from '../../../src/certNumbers.js';
import { recordDecision } from '../../../src/decisions.js';
import { grants, inScope, isScoped } from '../../../src/accessModel.js';
import { companyCopy } from './accessView.js';

/** @typedef {import('../../../src/accessModel.js').RoleDef} RoleDef */
/** @typedef {Record<string, any>} Row */
/**
 * @typedef {object} Change
 * @property {Row} data the stored company (not modified)
 * @property {RoleDef} role
 * @property {Row} args from the request
 * @property {string} email who is saving
 * @property {number} now
 * @property {string} today
 */
/** @typedef {{ data: Row, ids: string[], fields?: string[] }} Result */

const invalid = (/** @type {string} */ message) => new AccountError(400, 'invalid_request', message);
const unseen = () => new AccountError(404, 'not_found', 'Not found.');
const forbidden = (/** @type {string} */ message) => new AccountError(403, 'forbidden', message);

const text = (/** @type {unknown} */ v, max = 200) => (
  String(v ?? '').replace(/\p{Cc}/gu, ' ').trim().slice(0, max)
);
const whole = (/** @type {unknown} */ v) => (Number.isSafeInteger(v) && Number(v) >= 0 ? Number(v) : -1);

const DETAIL_FIELDS = ['name', 'type', 'relationship', 'title', 'employeeId', 'address'];
const SCOPE_FIELDS = ['department', 'costCenter'];
const PERSON_TYPES = ['individual', 'entity'];

/** The stored company, copied, with the lists a change may append to, and certificate numbering pinned. */
function editable(/** @type {Row} */ stored) {
  const data = structuredClone(stored || {});
  // appending to an older file must not move where numbering by date ends
  data.numberedFrom = numberedFrom(/** @type {any} */ ({ ...data, ledger: data.ledger || [] }));
  for (const list of ['stakeholders', 'ledger', 'drafts']) data[list] ||= [];
  return data;
}

/** A person the role reaches, or the same answer as for none. */
function reachedPerson(/** @type {Change} */ { role }, /** @type {Row} */ data, /** @type {unknown} */ id) {
  const person = data.stakeholders.find((/** @type {Row} */ s) => s.id === id);
  if (!person || !inScope(role, person)) throw unseen();
  return person;
}

/** The person fields the request sets, trimmed. */
function typed(/** @type {Row} */ args, /** @type {string[]} */ fields) {
  const out = /** @type {Record<string, string>} */ ({});
  for (const field of fields) if (args[field] !== undefined) out[field] = text(args[field]);
  if (out.name === '') throw invalid('Enter a name.');
  if (out.type !== undefined && !PERSON_TYPES.includes(out.type)) throw invalid('Choose individual or entity.');
  return out;
}

/** @returns {Result} */
function addPerson(/** @type {Change} */ change) {
  const { role, args } = change;
  const data = editable(change.data);
  const values = typed(args, [...DETAIL_FIELDS, ...SCOPE_FIELDS, 'email']);
  if (!values.name) throw invalid('Enter a name.');
  if (values.email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(values.email)) throw invalid('Enter a valid email address.');
  const person = {
    id: newId('sh'), email: '', type: 'individual', relationship: 'Employee', title: '', employeeId: '',
    costCenter: '', address: '', ...values,
  };
  if (!inScope(role, person)) {
    throw forbidden('Give a department or cost center that your role covers.');
  }
  data.stakeholders.push(person);
  return { data, ids: [person.id] };
}

/** @returns {Result} */
function updatePerson(/** @type {Change} */ change) {
  const { role, args } = change;
  const data = editable(change.data);
  const person = reachedPerson(change, data, args.id);
  // an invitation to the holder portal goes to this address, so changing it would open the person's records
  if (args.email !== undefined && text(args.email) !== text(person.email)) {
    throw forbidden('Only an owner or admin can change an email address.');
  }
  const moves = SCOPE_FIELDS.filter((f) => args[f] !== undefined && text(args[f]) !== text(person[f]));
  if (moves.length && isScoped(role)) throw forbidden('Your role cannot move people between departments.');
  const values = typed(args, isScoped(role) ? DETAIL_FIELDS : [...DETAIL_FIELDS, ...SCOPE_FIELDS]);
  const fields = Object.keys(values).filter((f) => values[f] !== (person[f] ?? ''));
  if (!fields.length) throw invalid('Nothing to change.');
  for (const field of fields) person[field] = values[field];
  return { data, ids: [person.id], fields };
}

/** One row of a draft of option grants, with only the fields a row has. */
function draftRow(/** @type {Change} */ change, /** @type {Row} */ data, /** @type {Row} */ row) {
  const person = reachedPerson(change, data, row?.holderId);
  const plan = (data.pools || []).find((/** @type {Row} */ p) => p.id === row.poolId);
  const out = {
    holderId: person.id,
    poolId: plan?.id,
    shares: whole(row.shares),
    strike: Number(row.strike),
    optionType: row.optionType === 'NSO' ? 'NSO' : 'ISO',
    vestStart: isDay(row.vestStart) ? row.vestStart : change.today,
    months: whole(row.months),
    cliffMonths: whole(row.cliffMonths ?? 0),
    every: whole(row.every ?? 1) || 1,
  };
  const spans = out.months > 0 && out.months <= 1200 && out.cliffMonths >= 0 && out.cliffMonths <= out.months
    && out.every > 0 && out.every <= 1200;
  if (!plan) throw invalid('Choose an equity plan.');
  if (!(out.shares > 0)) throw invalid('Enter a whole number of options above zero.');
  if (!(out.strike > 0) || !Number.isFinite(out.strike)) throw invalid('Enter an exercise price above zero.');
  if (!spans) throw invalid('Enter the vesting and cliff in whole months; the cliff cannot be longer.');
  return out;
}

/** @returns {Result} */
function createDraft(/** @type {Change} */ change) {
  const data = editable(change.data);
  const name = text(change.args.name, 120);
  const rows = Array.isArray(change.args.rows) ? change.args.rows : [];
  if (!name) throw invalid('Give the draft set a name.');
  if (!rows.length || rows.length > 100) throw invalid('Send between 1 and 100 rows.');
  const at = new Date(change.now).toISOString();
  const set = {
    id: newId('draft'), name, kind: 'options', status: 'draft', rows: rows.map((r) => draftRow(change, data, r)),
    created: at, updated: at,
  };
  data.drafts.push(set);
  return { data, ids: [set.id] };
}

/** @returns {Result} */
function approveDraft(/** @type {Change} */ change) {
  const data = editable(change.data);
  const set = data.drafts.find((/** @type {Row} */ s) => s.id === change.args.id);
  const reaches = (/** @type {Row} */ row) => inScope(change.role,
    data.stakeholders.find((/** @type {Row} */ s) => s.id === row.holderId));
  if (!set || set.kind !== 'options' || !(set.rows || []).length || !set.rows.every(reaches)) throw unseen();
  if (set.status !== 'draft') throw invalid('That draft set is not waiting for approval.');
  const problems = checkDraftSet(companyCopy(data), set);
  // whether a plan has enough left is only said to roles that already see the plan's balance; for the rest the
  // check runs again, in full, when an owner or admin issues the set
  const seesBalance = !isScoped(change.role) && grants(change.role, 'captable', 'view');
  const blocking = seesBalance ? problems : problems.filter((p) => /^(Row \d+|Add at least)/.test(p));
  if (blocking.length) throw invalid('This set cannot be approved as it stands. Ask an owner or admin to check it.');
  set.status = 'approved';
  set.updated = new Date(change.now).toISOString();
  return { data, ids: [set.id] };
}

/** @returns {Result} */
function recordExercise(/** @type {Change} */ change) {
  const { args, email, now, today } = change;
  const data = editable(change.data);
  const state = deriveState(companyCopy(data), today);
  const grant = state.grants.find((g) => g.id === args.grantId);
  if (!grant) throw unseen();
  reachedPerson(change, data, grant.holderId);
  const shares = whole(args.shares);
  const date = String(args.date || today);
  if (!['ISO', 'NSO', 'WARRANT'].includes(grant.awardType)) throw invalid('Ask an owner or admin to record this one.');
  // an award still waiting for its holder's answer, or turned down, cannot be exercised
  if (!['', undefined, 'accepted'].includes(grant.offerStatus)) throw invalid('Ask an owner or admin about this one.');
  if (!(shares > 0)) throw invalid('Enter how many to exercise.');
  if (!isDay(date) || date > today || date < grant.date) {
    throw invalid('Enter a date between the grant date and today.');
  }
  const entry = {
    id: newId('tx'), type: 'exercise', date, grantId: grant.id, shares, by: email,
    recorded: new Date(now).toISOString(),
  };
  data.ledger.push(entry);
  return { data, ids: [entry.id] };
}

/** @returns {Result} */
function updateCompany(/** @type {Change} */ change) {
  const data = editable(change.data);
  const company = (data.company ||= {});
  const fields = ['address', 'phone'].filter((f) => (
    change.args[f] !== undefined && text(change.args[f]) !== (company[f] ?? '')
  ));
  if (!fields.length) throw invalid('Nothing to change.');
  for (const field of fields) company[field] = text(change.args[field]);
  return { data, ids: /** @type {string[]} */ ([]), fields };
}

const APPLY = /** @type {Record<string, (change: Change) => Result>} */ ({
  'person.add': addPerson,
  'person.update': updatePerson,
  'draft.create': createDraft,
  'draft.approve': approveDraft,
  'exercise.record': recordExercise,
  'company.update': updateCompany,
});

/**
 * Make one permitted change. The caller has checked that the role holds the operation's permission.
 * @param {string} op a key of OPERATIONS (accessModel.js)
 * @param {Change} change
 * @returns {Result}
 */
export function applyOperation(op, change) {
  const result = APPLY[op](change);
  // the same decision record an owner's screen writes, so approvals show there too
  if (op === 'draft.approve') {
    recordDecision(result.data, /** @type {any} */ ({
      actor: change.email, action: 'accepted', source: 'draft-set', summary: 'Approved a draft set of option grants',
      docIds: result.ids, at: new Date(change.now).toISOString(),
    }));
  }
  return result;
}
