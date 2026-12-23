// @ts-check
// Records from a spreadsheet: people, issues, grants, exercises, transfers and leavers. A file is checked as a whole,
// row by row against the ledger's own rules, and nothing is applied unless every row passes.
import { uid, deriveState } from './model.js';
import { previewEntries } from './ledgerCheck.js';
import { planDeparture } from './departure.js';
import { checkGrantStrike } from './valuation.js';
import { isDay } from './ledgerRules.js';
import { LEAVING_REASONS } from './exerciseWindow.js';
import { effectiveLedger } from './corrections.js';
import { certPrefix } from './certNumbers.js';
import { RELATIONSHIPS } from './personPages.js';
import { importKey, importedBefore, similarRows } from './sheetDuplicates.js';

/** @typedef {import('./types.js').CompanyData} CompanyData */
/** @typedef {Record<string, any>} Row */
/** @typedef {{ key: string, header: string, type?: 'text'|'date'|'whole'|'money', required?: boolean,
 *   help: string }} Column */
/** @typedef {{ row: number, column: string, message: string }} RowError row is the line number in the file */
/**
 * @typedef {object} Plan
 * @property {string[]} fileProblems reasons the file as a whole cannot be read
 * @property {RowError[]} errors one for each row that is wrong
 * @property {number} rows rows with something in them
 * @property {Row[]} people new stakeholder records
 * @property {Row[]} entries new ledger entries
 * @property {string[][]} summary what each good row will do, as [row number, words]
 * @property {number[]} lines the file line behind each of the entries
 * @property {number[]} personLines and behind each of the people
 * @property {{ row: number, message: string }[]} warnings good rows that look like something already there
 * @property {{ row: number, message: string }[]} unchecked rows that hang on a wrong row and could not be checked
 * @property {string} key marks everything the file adds, so that it is added only once
 */

const col = (/** @type {string} */ key, /** @type {string} */ header, /** @type {string} */ help,
  /** @type {Partial<Column>} */ more = {}) => /** @type {Column} */ ({ key, header, help, ...more });
const need = { required: true };
const day = { type: /** @type {const} */ ('date') };
const whole = { type: /** @type {const} */ ('whole') };
const money = { type: /** @type {const} */ ('money') };
const HOLDER = 'name or email address, as on record';
export const AWARDS = ['ISO', 'NSO', 'RSU', 'SAR', 'WARRANT'];

/** @type {Record<string, { label: string, columns: Column[] }>} */
export const IMPORT_KINDS = {
  people: {
    label: 'People',
    columns: [col('name', 'Name', 'full legal name', need), col('email', 'Email', 'email address'),
      col('type', 'Type', 'individual or entity'), col('relationship', 'Relationship', 'employee, investor, …'),
      col('title', 'Job title', ''), col('employeeId', 'Employee ID', ''), col('costCenter', 'Cost center', ''),
      col('address', 'Address', 'postal address')],
  },
  issues: {
    label: 'Share issues',
    columns: [col('holder', 'Stakeholder', HOLDER, need), col('shareClass', 'Share class', 'name of a class', need),
      col('shares', 'Shares', 'whole number', { ...need, ...whole }),
      col('date', 'Issue date', 'YYYY-MM-DD', { ...need, ...day }),
      col('price', 'Price per share', 'what was paid for each', money), col('note', 'Note', '')],
  },
  grants: {
    label: 'Grants',
    columns: [col('label', 'Grant ID', 'numbered for you when left empty'),
      col('holder', 'Stakeholder', HOLDER, need), col('awardType', 'Award type', AWARDS.join(', '), need),
      col('plan', 'Plan', 'name of a plan; not needed for warrants'),
      col('shareClass', 'Share class', 'warrants only'),
      col('shares', 'Quantity', 'whole number', { ...need, ...whole }),
      col('strike', 'Exercise price', '0 for RSUs', money),
      col('date', 'Grant date', 'YYYY-MM-DD', { ...need, ...day }),
      col('vestStart', 'Vesting start', 'grant date when left empty', day),
      col('months', 'Vesting months', '', whole), col('cliffMonths', 'Cliff months', '', whole),
      col('every', 'Vests every (months)', '1 when left empty', whole),
      col('expiresOn', 'Expiry date', 'YYYY-MM-DD', day),
      col('fmvOverride', 'Reason for the price', 'only when below fair market value or none is recorded')],
  },
  exercises: {
    label: 'Exercises',
    columns: [col('grant', 'Grant ID', 'as on record', need),
      col('date', 'Exercise date', 'YYYY-MM-DD', { ...need, ...day }),
      col('shares', 'Shares', 'whole number', { ...need, ...whole }),
      col('fmv', 'Value per share', 'on the exercise date', money)],
  },
  transfers: {
    label: 'Transfers',
    columns: [col('certificate', 'Certificate', 'for example CS-1', need),
      col('to', 'To', HOLDER, need), col('shares', 'Shares', 'whole number', { ...need, ...whole }),
      col('date', 'Transfer date', 'YYYY-MM-DD', { ...need, ...day })],
  },
  leavers: {
    label: 'Leavers',
    columns: [col('holder', 'Stakeholder', HOLDER, need),
      col('date', 'Service ends', 'YYYY-MM-DD', { ...need, ...day }),
      col('reason', 'Reason', LEAVING_REASONS.join(', ').replace(/_/g, ' '), need),
      col('exercisableUntil', 'Last day to exercise', 'only to override the plan', day),
      col('repurchase', 'Buy back unvested shares', 'yes or no')],
  },
};

const fold = (/** @type {unknown} */ v) => String(v ?? '').trim().toLowerCase();

/** A cell's value in the column's type, or the reason it cannot be read. */
function cell(/** @type {Column} */ column, /** @type {string} */ raw) {
  const text = raw.trim();
  if (!text) return column.required ? { problem: 'is empty' } : { value: undefined };
  if (column.type === 'date') return isDay(text) ? { value: text } : { problem: 'is not a date written YYYY-MM-DD' };
  if (column.type !== 'whole' && column.type !== 'money') return { value: text };
  const plain = text.replace(/^\$/, '');
  if (!/^(\d+|\d{1,3}(,\d{3})+)(\.\d+)?$/.test(plain)) return { problem: 'is not a number' };
  const value = Number(plain.replace(/,/g, ''));
  if (column.type === 'whole' && !Number.isSafeInteger(value)) return { problem: 'is not a whole number' };
  return { value };
}

/** The one record a name stands for. Two with the same name is an error, not a guess. */
function one(/** @type {Row[]} */ records, /** @type {string} */ text, /** @type {string[]} */ keys,
  /** @type {string} */ what) {
  for (const key of keys) {
    const found = records.filter((r) => fold(r[key]) === fold(text));
    if (found.length === 1) return found[0];
    if (found.length > 1) throw new RowProblem('', `More than one ${what} is called "${text}".`);
  }
  throw new RowProblem('', `There is no ${what} "${text}".`);
}

class RowProblem extends Error {
  constructor(/** @type {string} */ column, /** @type {string} */ message) {
    super(message);
    this.column = column;
  }
}

/** A certificate that is not on record at all may be one an earlier row of the file would have created. */
class MissingCertificate extends RowProblem {
  constructor(/** @type {string} */ label, /** @type {boolean} */ mayFollow) {
    super('Certificate', `There is no certificate "${label}".`);
    this.mayFollow = mayFollow;
  }
}

/** A certificate number in its two parts, such as CS and 4. */
const numberOf = (/** @type {unknown} */ label) => /^(.+)-(\d+)$/.exec(fold(label));

/**
 * Whether a certificate that is not on record is one the failed rows before this one would have made: a class's next
 * numbers, two for each such row (the new certificate and the balance). Anything else is simply wrong.
 */
function mayFollow(/** @type {Context} */ c, /** @type {string} */ label, /** @type {{ label: string }[]} */ known) {
  const [, prefix, number] = numberOf(label) || [];
  if (!prefix || !c.data.classes.some((k) => fold(certPrefix(k)) === prefix)) return false;
  const highest = Math.max(0, ...known.map((k) => numberOf(k.label)).filter((m) => m?.[1] === prefix)
    .map((m) => Number(m?.[2])));
  return Number(number) > highest && Number(number) <= highest + 2 * (c.failed.get(prefix) || 0);
}

/** @typedef {{ data: CompanyData, user: string, stamp: () => Row, named: Set<string>, taken: Set<string>,
 *   failed: Map<string, number> }} Context
 *  named holds the grant IDs written in the file, so that a numbered one never takes one of them; taken holds those
 *  of the rows read so far; failed counts the wrong transfer rows of each certificate prefix */
/** @typedef {{ line: number, made: Made }} Built */
/** @typedef {{ entries?: Row[], person?: Row, words: string }} Made */

const holderOf = (/** @type {Context} */ c, /** @type {string} */ text) =>
  one(c.data.stakeholders, text, ['email', 'name'], 'stakeholder');

/** Grants as they stand after corrections: a voided one is gone and a renamed one has its new ID. */
const grantsOf = (/** @type {Context} */ c) =>
  /** @type {Row[]} */ (effectiveLedger(c.data).filter((t) => t.type === 'grant'));

function freeLabel(/** @type {Context} */ c, /** @type {Set<string>} */ used) {
  let number = used.size + 1;
  while (used.has(`es-${number}`) || c.named.has(`es-${number}`)) number += 1;
  return `ES-${number}`;
}

/** The relationship as the app spells it, so that the team pages find the person. */
function relationshipOf(/** @type {string | undefined} */ text) {
  if (!text) return undefined;
  if (RELATIONSHIPS.includes(fold(text))) return fold(text);
  throw new RowProblem('Relationship', `Relationship is one of ${RELATIONSHIPS.join(', ')}.`);
}

/** Two people may share a name when their email addresses tell them apart. */
function newPersonProblem(/** @type {Context} */ c, /** @type {Row} */ v) {
  if (v.email && c.data.stakeholders.some((s) => fold(s.email) === fold(v.email))) {
    throw new RowProblem('Email', 'A stakeholder with that email is already on record or higher up in this file.');
  }
  if (c.data.stakeholders.some((s) => fold(s.name) === fold(v.name) && !(v.email && s.email))) {
    throw new RowProblem('Name', 'A stakeholder with that name is already on record or higher up in this file. '
      + 'Two people with one name need different email addresses.');
  }
}

/** The kind of award, and the plan or share class it comes from. */
function awardOf(/** @type {Context} */ c, /** @type {Row} */ v) {
  const type = v.awardType.toUpperCase();
  if (!AWARDS.includes(type)) throw new RowProblem('Award type', `Award type is one of ${AWARDS.join(', ')}.`);
  const warrant = type === 'WARRANT';
  if (!warrant && !v.plan) throw new RowProblem('Plan', 'Plan is empty.');
  const plan = v.plan ? one(c.data.pools, v.plan, ['name'], 'plan') : null;
  if (plan?.awardTypes?.length && !plan.awardTypes.includes(/** @type {any} */ (type))) {
    throw new RowProblem('Award type', `${plan.name} does not allow ${type} awards.`);
  }
  if (warrant && !v.shareClass) throw new RowProblem('Share class', 'A warrant needs a share class.');
  const cls = warrant ? one(c.data.classes, v.shareClass, ['name'], 'share class') : null;
  return { poolId: plan?.id || '', ...(cls ? { classId: cls.id } : {}), awardType: type, optionType: type };
}

/** The exercise price, held to the same fair market value rule as the grant form. */
function priceOf(/** @type {Context} */ c, /** @type {Row} */ v) {
  const strike = v.strike || 0;
  const value = checkGrantStrike(c.data, {
    date: v.date, strike, awardType: v.awardType.toUpperCase(), overrideReason: v.fmvOverride || '',
  });
  if (!value.ok) throw new RowProblem('Exercise price', value.message);
  const override = value.override;
  return { strike, ...(override ? { fmvOverride: { ...override, by: c.user, at: new Date().toISOString() } } : {}) };
}

function vestingOf(/** @type {Row} */ v) {
  if ((v.cliffMonths || 0) > (v.months || 0)) {
    throw new RowProblem('Cliff months', 'The cliff cannot be longer than the vesting period.');
  }
  return {
    vestStart: v.vestStart || v.date, months: v.months || 0, cliffMonths: v.cliffMonths || 0, every: v.every || 1,
  };
}

/** @type {Record<string, (c: Context, v: Row) => Made>} */
const BUILD = {
  people(c, v) {
    const type = fold(v.type) || 'individual';
    if (!['individual', 'entity'].includes(type)) throw new RowProblem('Type', 'Type is individual or entity.');
    if (v.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v.email)) {
      throw new RowProblem('Email', 'That is not an email address.');
    }
    newPersonProblem(c, v);
    const relationship = relationshipOf(v.relationship);
    const person = /** @type {Row} */ ({ id: uid('sh'), ...v, relationship, type, email: v.email || '' });
    for (const key of Object.keys(person)) if (person[key] === undefined) delete person[key];
    c.data.stakeholders.push(/** @type {any} */ (person));
    return { person, words: `Add ${v.name}` };
  },

  issues(c, v) {
    const holder = holderOf(c, v.holder);
    const cls = one(c.data.classes, v.shareClass, ['name'], 'share class');
    const entry = {
      ...c.stamp(), type: 'issue', date: v.date, holderId: holder.id, classId: cls.id, shares: v.shares,
      price: v.price || 0, ...(v.note ? { note: v.note } : {}),
    };
    return { entries: [entry], words: `Issue ${v.shares} ${cls.name} to ${holder.name} on ${v.date}` };
  },

  grants(c, v) {
    const holder = holderOf(c, v.holder);
    const terms = awardOf(c, v);
    const used = new Set([...grantsOf(c).map((g) => fold(g.label)), ...c.taken]);
    const label = v.label || freeLabel(c, used);
    if (used.has(fold(label))) throw new RowProblem('Grant ID', `Grant ID ${label} is already used.`);
    c.taken.add(fold(label));
    const entry = {
      ...c.stamp(), type: 'grant', date: v.date, label, holderId: holder.id, ...terms, ...priceOf(c, v),
      shares: v.shares, ...vestingOf(v), ...(v.expiresOn ? { expiresOn: v.expiresOn } : {}),
    };
    return {
      entries: [entry], words: `Grant ${v.shares} ${terms.awardType} to ${holder.name} as ${label} on ${v.date}`,
    };
  },

  exercises(c, v) {
    const grant = one(grantsOf(c), v.grant, ['label'], 'grant');
    const entry = {
      ...c.stamp(), type: 'exercise', date: v.date, grantId: grant.id, shares: v.shares,
      ...(v.fmv === undefined ? {} : { fmv: v.fmv }),
    };
    return { entries: [entry], words: `Exercise ${v.shares} of ${grant.label} on ${v.date}` };
  },

  transfers(c, v) {
    const held = deriveState(c.data, v.date).certs;
    const known = deriveState(c.data, '9999-12-31').allCerts;
    if (!known.some((k) => fold(k.label) === fold(v.certificate))) {
      throw new MissingCertificate(v.certificate, mayFollow(c, v.certificate, known));
    }
    const cert = one(held, v.certificate, ['label'], `certificate held on ${v.date}`);
    const to = holderOf(c, v.to);
    if (to.id === cert.holderId) throw new RowProblem('To', `${to.name} already holds ${cert.label}.`);
    const entry = {
      ...c.stamp(), type: 'transfer', date: v.date, certId: cert.id, toHolderId: to.id, shares: v.shares,
    };
    return { entries: [entry], words: `Transfer ${v.shares} of ${cert.label} to ${to.name} on ${v.date}` };
  },

  leavers(c, v) {
    const holder = holderOf(c, v.holder);
    const reason = fold(v.reason).replace(/ /g, '_');
    if (!(/** @type {string[]} */ (LEAVING_REASONS)).includes(reason)) {
      throw new RowProblem('Reason', `Reason is one of ${LEAVING_REASONS.join(', ').replace(/_/g, ' ')}.`);
    }
    if (v.repurchase && !['yes', 'no'].includes(fold(v.repurchase))) {
      throw new RowProblem('Buy back unvested shares', 'Write yes or no.');
    }
    const departure = planDeparture(c.data, {
      holderId: holder.id, date: v.date, reason, repurchase: fold(v.repurchase) === 'yes',
      ...(v.exercisableUntil ? { exercisableUntil: v.exercisableUntil } : {}),
    });
    if (departure.problems.length) throw new RowProblem('', departure.problems[0].message);
    const entries = departure.entries.map((e) => ({ ...e, by: c.user }));
    return { entries, words: `End service for ${holder.name} on ${v.date} (${entries.length} entries)` };
  },
};

const PROBLEM_COLUMN = 'Problem';

/**
 * Where each known column sits in the file's heading row.
 * @returns {{ at: Map<Column, number>, problems: string[] }}
 */
function headings(/** @type {Column[]} */ columns, /** @type {string[]} */ head) {
  const at = new Map();
  /** @type {string[]} */
  const problems = [];
  head.forEach((text, index) => {
    // the messages of a returned error file are not data
    if (!text.trim() || fold(text) === fold(PROBLEM_COLUMN)) return;
    const column = columns.find((c) => fold(c.header) === fold(text));
    // a column that would be silently ignored may hold something the person expects to be recorded
    if (!column) problems.push(`"${text}" is not a column of this template.`);
    else if (at.has(column)) problems.push(`The column "${column.header}" is there twice.`);
    else at.set(column, index);
  });
  for (const column of columns) {
    if (column.required && !at.has(column)) problems.push(`The column "${column.header}" is missing.`);
  }
  return { at, problems };
}

/** A row's values by key, or the first thing wrong with its cells. */
function valuesOf(/** @type {Map<Column, number>} */ at, /** @type {string[]} */ row) {
  /** @type {Row} */
  const values = {};
  for (const [column, index] of at) {
    const read = cell(column, String(row[index] ?? ''));
    if (read.problem) throw new RowProblem(column.header, `${column.header} ${read.problem}.`);
    values[column.key] = read.value;
  }
  return values;
}

// these read what earlier rows of the same file did, so each is checked against the ledger before the next is read
const ONE_BY_ONE = new Set(['transfers', 'leavers']);

/**
 * Holds built rows to the ledger's rules. A group that passes together is taken as it is; one that does not is split
 * until the rows at fault are found. That keeps a long file from being replayed once for every row.
 * @param {Plan} plan
 * @param {CompanyData} working gains what passes
 * @param {Built[]} rows in date order
 */
function settle(plan, working, rows) {
  if (!rows.length) return;
  const entries = /** @type {any[]} */ (rows.flatMap((r) => r.made.entries || []));
  const broken = entries.length ? previewEntries(working, entries) : [];
  if (broken.length && rows.length > 1) {
    const half = Math.ceil(rows.length / 2);
    settle(plan, working, rows.slice(0, half));
    settle(plan, working, rows.slice(half));
    return;
  }
  if (broken.length) {
    plan.errors.push({ row: rows[0].line, column: '', message: broken[0].message });
    return;
  }
  working.ledger.push(...entries);
  plan.entries.push(...entries);
  for (const { line, made } of rows) {
    plan.lines.push(...(made.entries || []).map(() => line));
    if (made.person) {
      plan.people.push(made.person);
      plan.personLines.push(line);
    }
    plan.summary.push([String(line), made.words]);
  }
}

/** The rows with something in them, or why the file as a whole cannot be read. */
function readTable(/** @type {string} */ kind, /** @type {string[][]} */ table) {
  const spec = IMPORT_KINDS[kind];
  const none = { at: new Map(), lines: /** @type {{ row: string[], line: number }[]} */ ([]) };
  if (!spec) return { ...none, problems: ['Choose what the file holds.'] };
  if (!table.length) return { ...none, problems: ['The file is empty.'] };
  const { at, problems } = headings(spec.columns, table[0]);
  const lines = table.slice(1).map((row, index) => ({ row, line: index + 2 }))
    .filter(({ row }) => [...at.values()].some((i) => String(row[i] ?? '').trim()));
  const most = ONE_BY_ONE.has(kind) ? 200 : 2000; // beyond this the check holds up the browser too long
  if (lines.length > most) problems.push(`A file may hold ${most} ${spec.label.toLowerCase()} rows. Split it.`);
  else if (!problems.length && !lines.length) problems.push('There are no rows under the headings.');
  return { at, lines, problems };
}

/** Each row's values, or what is wrong with its cells. */
function parseRows(/** @type {Map<Column, number>} */ at, /** @type {{ row: string[], line: number }[]} */ lines) {
  return lines.map(({ row, line }) => {
    try {
      return { line, values: valuesOf(at, row) };
    } catch (e) {
      if (!(e instanceof RowProblem)) throw e;
      // the certificate of a wrong transfer row still says which numbers that row would have used up
      const certificate = [...at].find(([c]) => c.key === 'certificate');
      const values = /** @type {Row} */ (certificate ? { certificate: String(row[certificate[1]] ?? '') } : {});
      return { line, values, problem: e };
    }
  });
}

/** Why a file whose content was added before is refused. */
function repeatProblem(/** @type {CompanyData} */ data, /** @type {string} */ key) {
  const before = importedBefore(data, key);
  if (!before.length) return '';
  const when = before.find((r) => r.recorded)?.recorded.slice(0, 10);
  return `These rows were already added${when ? ` on ${when}` : ''}. Adding them again would record them twice.`;
}

/** Sorts a row's problem into an error, or a row that could not be checked because an earlier one is wrong. */
function report(/** @type {Plan} */ plan, /** @type {number} */ line, /** @type {Error} */ e) {
  if (e instanceof MissingCertificate && e.mayFollow && plan.errors.length) {
    const first = plan.errors[0].row;
    plan.unchecked.push({
      row: line, message: `Not checked. ${e.message} Row ${first}, which is wrong, may be the one that creates it.`,
    });
    return;
  }
  plan.errors.push({ row: line, column: /** @type {any} */ (e).column || '', message: e.message });
}

/** Notes a transfer row that did not go through, for the rows that name what it would have made. */
function countFailed(/** @type {Plan} */ plan, /** @type {Context} */ context, /** @type {number} */ line,
  /** @type {Row} */ values) {
  const prefix = numberOf(values.certificate)?.[1];
  if (prefix && [...plan.errors, ...plan.unchecked].some((p) => p.row === line)) {
    context.failed.set(prefix, (context.failed.get(prefix) || 0) + 1);
  }
}

/** Checks each row against the ledger as the rows before it leave it. */
function buildRows(/** @type {Plan} */ plan, /** @type {string} */ kind, /** @type {Context} */ context,
  /** @type {ReturnType<typeof parseRows>} */ rows) {
  const working = context.data;
  // entries are taken in date order, so that a file need not be sorted; errors are reported by line
  const when = (/** @type {{ values: Row }} */ r) => String(r.values.date ?? '');
  /** @type {Built[]} */
  let waiting = [];
  for (const { line, values, problem } of [...rows].sort((a, b) => when(a).localeCompare(when(b)) || a.line - b.line)) {
    try {
      if (problem) throw problem;
      waiting.push({ line, made: BUILD[kind](context, values) });
    } catch (e) {
      if (!(e instanceof Error)) throw e;
      report(plan, line, e);
    }
    // a transfer or a departure is worked out from the ledger as the rows before it leave it
    if (ONE_BY_ONE.has(kind)) {
      settle(plan, working, waiting);
      waiting = [];
      countFailed(plan, context, line, values);
    }
  }
  settle(plan, working, waiting);
}

/** Marks what the file adds with its key. */
function mark(/** @type {Plan} */ plan) {
  for (const record of [...plan.people, ...plan.entries]) record.importKey = plan.key;
}

/**
 * Checks a whole file. Nothing is changed.
 * @param {CompanyData} data
 * @param {string} kind
 * @param {string[][]} table the heading row, then the rows
 * @param {string} user
 * @returns {Plan}
 */
export function checkImport(data, kind, table, user) {
  /** @type {Plan} */
  const plan = {
    fileProblems: [], errors: [], rows: 0, people: [], entries: [], summary: [], lines: [], personLines: [],
    warnings: [], unchecked: [], key: '',
  };
  const { at, lines, problems } = readTable(kind, table);
  plan.rows = lines.length;
  if (problems.length) return { ...plan, fileProblems: problems };
  const rows = parseRows(at, lines);
  plan.key = importKey(kind, rows.map((r) => r.values));
  // a file with an unreadable cell was never added, so only a readable one can be a repeat
  const repeat = rows.some((r) => r.problem) ? '' : repeatProblem(data, plan.key);
  if (repeat) return { ...plan, fileProblems: [repeat] };
  const working = { ...data, stakeholders: [...data.stakeholders], ledger: [...data.ledger] };
  const stamp = () => ({ id: uid('tx'), recorded: new Date().toISOString(), by: user });
  const named = new Set(rows.map((r) => fold(r.values.label)));
  buildRows(plan, kind, { data: working, user, stamp, named, taken: new Set(), failed: new Map() }, rows);
  mark(plan);
  plan.warnings = similarRows(data, plan.entries.map((entry, i) => ({ line: plan.lines[i], entry })));
  plan.errors.sort((a, b) => a.row - b.row);
  plan.summary.sort((a, b) => Number(a[0]) - Number(b[0]));
  return plan;
}

/**
 * Adds a checked file's records. The file is checked again against the data as it is now.
 * @param {CompanyData} data changed in place, only when nothing is wrong
 * @param {string} kind
 * @param {string[][]} table
 * @param {string} user
 * @returns {Plan} what was applied, or the problems that stopped it
 */
export function applyImport(data, kind, table, user) {
  const plan = checkImport(data, kind, table, user);
  if (plan.fileProblems.length || plan.errors.length) return plan;
  data.stakeholders.push(.../** @type {any[]} */ (plan.people));
  data.ledger.push(.../** @type {any[]} */ (plan.entries));
  return plan;
}

/**
 * The whole file again with what is wrong beside each wrong row. Corrected, it can be checked as it is: the message
 * column is ignored, and the good rows are still there.
 * @param {string[][]} table
 * @param {{ row: number, message: string }[]} problems
 * @returns {string[][]}
 */
export function errorTable(table, problems) {
  const head = table[0] || [];
  const kept = head.map((_, i) => i).filter((i) => fold(head[i]) !== fold(PROBLEM_COLUMN));
  const messages = new Map(problems.map((p) => [p.row, p.message]));
  const line = (/** @type {string[]} */ row) => kept.map((i) => String(row[i] ?? ''));
  return [[...line(head), PROBLEM_COLUMN],
    ...table.slice(1).map((row, index) => [...line(row), messages.get(index + 2) || ''])];
}
