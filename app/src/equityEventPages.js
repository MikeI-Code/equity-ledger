// @ts-check
// Stock splits, preferred shares converting to common and new exercise prices: a form for each, with the figures
// before and after shown before anything is saved.
import { capTable, deriveState, uid } from './model.js';
import { effectiveLedger } from './corrections.js';
import { classesAt, covers } from './equityEvents.js';
import { previewEntries } from './ledgerCheck.js';
import { checkGrantStrike } from './valuation.js';
import { sharePrice } from './fmt.js';
import {
  forgetDrafts, input, previewedValues, previewThenRecord, problemBox, select, text,
} from './formKit.js';

/** @typedef {import('./pageContext.js').PageContext} PageContext */
/** @typedef {import('./registry.js').Submission} Submission */
/** @typedef {import('./formKit.js').Values} Values */
/** @typedef {Record<string, any>} Row */

const TABS = /** @type {const} */ ([
  ['split', 'Stock split'], ['convert', 'Convert preferred'], ['reprice', 'Reprice'],
]);
const DAY = /^\d{4}-\d{2}-\d{2}$/;

const stateAt = (/** @type {PageContext} */ ctx, /** @type {string} */ date, /** @type {Row[]} */ more = []) => (
  deriveState(/** @type {any} */ ({ ...ctx.data, ledger: [...effectiveLedger(ctx.data), ...more] }),
    DAY.test(date) ? date : ctx.today())
);

const entry = (/** @type {PageContext} */ ctx, /** @type {string} */ type, /** @type {Values} */ values,
  /** @type {Row} */ rest) => ({
  id: uid('tx'), type, date: text(values, 'date'), recorded: new Date().toISOString(), by: ctx.user.email, ...rest,
  ...(text(values, 'note') ? { note: text(values, 'note') } : {}),
});

/** The entry and why the save check would refuse it. */
const checked = (/** @type {PageContext} */ ctx, /** @type {Row} */ e) => (
  { entries: [e], problems: previewEntries(ctx.data, /** @type {any} */ ([e])) }
);

const table = (/** @type {string[]} */ head, /** @type {string[][]} */ rows) => (
  `<div class="scroll"><table><thead><tr>${head.map((h) => `<th>${h}</th>`).join('')}</tr></thead><tbody>`
  + `${rows.map((r) => `<tr>${r.map((c) => `<td>${c}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`
);
const change = (/** @type {string} */ from, /** @type {string} */ to) => (
  from === to ? from : `${from} → <b>${to}</b>`
);

// ---------- what changes ----------
function classRows(/** @type {PageContext} */ ctx, /** @type {any} */ before, /** @type {any} */ after) {
  const held = (/** @type {any} */ state, /** @type {string} */ id) => /** @type {Row[]} */ (state.certs)
    .filter((c) => c.classId === id).reduce((a, c) => a + c.shares, 0);
  const then = new Map(classesAt(ctx.data, before).map((c) => [c.id, c]));
  return classesAt(ctx.data, after).map((c) => {
    const was = /** @type {Row} */ (then.get(c.id));
    const maybe = (/** @type {number | undefined} */ n, /** @type {(v: number) => string} */ format) => (
      n == null ? '—' : format(n)
    );
    return [ctx.esc(c.name), change(ctx.num(held(before, c.id)), ctx.num(held(after, c.id))),
      change(maybe(was.authorized, ctx.num), maybe(c.authorized, ctx.num)),
      change(maybe(was.issuePrice, ctx.price), maybe(c.issuePrice, ctx.price)),
      c.kind === 'preferred' ? change(String(was.conversionRatio || 1), String(c.conversionRatio || 1)) : '—'];
  });
}

function ownershipRows(/** @type {PageContext} */ ctx, /** @type {any} */ before, /** @type {any} */ after) {
  const rowsOf = (/** @type {any} */ state) => new Map(capTable(ctx.data, state).rows.map(
    (/** @type {Row} */ r) => [r.holderId, r],
  ));
  const was = rowsOf(before);
  const now = rowsOf(after);
  const none = { fd: 0, pctFD: 0 };
  return [...new Set([...was.keys(), ...now.keys()])].map((id) => {
    const a = was.get(id) || none;
    const b = now.get(id) || none;
    return [ctx.holderName(id), change(ctx.num(a.fd), ctx.num(b.fd)), change(ctx.pct(a.pctFD), ctx.pct(b.pctFD))];
  });
}

function awardRows(/** @type {PageContext} */ ctx, /** @type {any} */ before, /** @type {any} */ after) {
  const was = new Map([...before.grants, ...before.phantoms].map((g) => [g.id, g]));
  return [...after.grants, ...after.phantoms].filter((g) => was.get(g.id)?.outstanding > 0).map((g) => {
    const a = /** @type {Row} */ (was.get(g.id));
    return [ctx.esc(g.label), ctx.holderName(g.holderId), change(ctx.num(a.outstanding), ctx.num(g.outstanding)),
      change(ctx.price(a.strike || 0), ctx.price(g.strike || 0))];
  });
}

const OWNERS = ['Holder', 'Fully diluted shares', 'Fully diluted %'];
const AWARDS = ['Award', 'Holder', 'Outstanding', 'Price'];

// ---------- split ----------
const covered = (/** @type {Row[]} */ classes, /** @type {string} */ classId) => (
  classes.filter((c) => covers({ classId }, c.id))
);

/** New authorized shares or par for the covered classes, with what they were on the day. */
function newTerms(/** @type {Row[]} */ classes, /** @type {Values} */ values, /** @type {string} */ prefix,
  /** @type {'authorized' | 'par'} */ field) {
  const given = classes.filter((c) => text(values, `${prefix}_${c.id}`) !== '');
  if (!given.length) return {};
  const name = field === 'par' ? 'par' : 'authorized';
  return {
    [`${name}Before`]: Object.fromEntries(given.filter((c) => c[field] != null).map((c) => [c.id, c[field]])),
    [`${name}After`]: Object.fromEntries(given.map((c) => [c.id, Number(text(values, `${prefix}_${c.id}`))])),
  };
}

function splitBuilt(/** @type {PageContext} */ ctx, /** @type {Values} */ values) {
  const classId = text(values, 'classId');
  const classes = covered(stateAt(ctx, text(values, 'date')).classes, classId);
  return checked(ctx, entry(ctx, 'split', values, {
    classId,
    numerator: Number(text(values, 'numerator')),
    denominator: Number(text(values, 'denominator')),
    rounding: 'down',
    ...newTerms(classes, values, 'auth', 'authorized'),
    ...newTerms(classes, values, 'par', 'par'),
  }));
}

function splitPreview(/** @type {PageContext} */ ctx, /** @type {Values} */ values) {
  const { entries: [e], problems } = splitBuilt(ctx, values);
  if (problems.length) return '';
  const before = stateAt(ctx, String(e.date));
  const after = stateAt(ctx, String(e.date), [e]);
  const plans = after.pools.map((p) => [ctx.esc(p.name),
    change(ctx.num(before.pools.find((q) => q.id === p.id)?.available || 0), ctx.num(p.available))]);
  const dropped = /** @type {Row[]} */ (after.splits.find((/** @type {Row} */ s) => s.id === e.id)?.dropped || []);
  const commonOnly = ctx.data.classes.some((c) => c.id === e.classId && c.kind === 'common');
  const note = commonOnly ? '<p class="note">Only common is split, so preferred share counts stay and each preferred '
    + 'share converts into more common (see the conversion ratio). Fully diluted figures count preferred shares as '
    + 'the common they convert into.</p>' : '';
  return `<h3>Share classes</h3>${table(['Class', 'Shares outstanding', 'Authorized', 'Issue price',
    'Converts to common at'], classRows(ctx, before, after))}${note}
    <h3>Ownership</h3>${table(OWNERS, ownershipRows(ctx, before, after))}
    <h3>Awards</h3>${table(AWARDS, awardRows(ctx, before, after))}
    <h3>Equity plans</h3>${table(['Plan', 'Available'], plans)}
    ${dropped.length ? `<h3>Fractions dropped (pay cash in lieu)</h3>${table(['Certificate', 'Holder', 'Fraction'],
    dropped.map((d) => [ctx.esc(d.label), ctx.holderName(d.holderId), String(Number(d.fraction.toFixed(6)))]))}`
    : ''}`;
}

function splitFields(/** @type {PageContext} */ ctx) {
  const key = 'split';
  const state = stateAt(ctx, ctx.today());
  const options = /** @type {[string, string][]} */ ([['all', 'Every class'],
    ...ctx.data.classes.map((c) => [c.id, `${c.name} only`])]);
  const terms = state.classes.map((c) => input(key, `auth_${c.id}`, `${ctx.esc(c.name)}: authorized after`, {
    type: 'number', attrs: 'min="0" step="1"', hint: c.authorized == null ? '' : `now ${ctx.num(c.authorized)}`,
  }) + input(key, `par_${c.id}`, `${ctx.esc(c.name)}: par after`, {
    type: 'number', attrs: 'min="0" step="any"', hint: c.par == null ? '' : `now ${sharePrice(c.par)}`,
  })).join('');
  return `${select(key, 'classId', 'Which shares', options, { value: 'all' })}
    ${input(key, 'numerator', 'New shares', { type: 'number', attrs: 'min="1" step="1"', hint: '10 for 10-for-1' })}
    ${input(key, 'denominator', 'For every old', { type: 'number', value: 1, attrs: 'min="1" step="1"' })}
    ${input(key, 'date', 'Effective date', { type: 'date', value: ctx.today() })}
    ${input(key, 'note', 'Note', { hint: 'for example the board consent' })}
    <p class="muted">A split does not change authorized shares or par by itself: enter what the charter amendment
    says, or leave blank to keep them. Used only for the classes this split covers. A SAFE's or note's dollar cap,
    amount and discount do not change.</p>${terms}`;
}

// ---------- conversion ----------
const convertible = (/** @type {PageContext} */ ctx, /** @type {any} */ state) => state.certs.filter(
  (/** @type {Row} */ c) => !c.restricted && ctx.data.classes.find((k) => k.id === c.classId)?.kind === 'preferred',
);

function convertBuilt(/** @type {PageContext} */ ctx, /** @type {Values} */ values) {
  const state = stateAt(ctx, text(values, 'date'));
  const certId = text(values, 'certId');
  const cert = state.certs.find((c) => c.id === certId);
  if (!cert) return { entries: [], problems: ['Choose preferred shares that are outstanding on that date.'] };
  const own = state.classes.find((c) => c.id === cert.classId)?.conversionRatio || 1;
  return checked(ctx, entry(ctx, 'convert_class', values, {
    certId,
    shares: Number(text(values, 'shares')),
    toClassId: text(values, 'toClassId'),
    // recorded, so that a later change to the class record does not alter what was converted
    ratio: text(values, 'ratio') === '' ? own : Number(text(values, 'ratio')),
  }));
}

function convertPreview(/** @type {PageContext} */ ctx, /** @type {Values} */ values) {
  const { entries: [e], problems } = convertBuilt(ctx, values);
  if (problems.length) return '';
  const before = stateAt(ctx, String(e.date));
  const after = stateAt(ctx, String(e.date), [e]);
  const certs = after.certs.filter((c) => c.id === e.id || c.id === e.id + '_r')
    .map((c) => [ctx.esc(c.label), ctx.holderName(c.holderId), ctx.clsName(c.classId), ctx.num(c.shares)]);
  return `<p>Converts at ${ctx.esc(e.ratio)} common shares for each preferred share.</p>
    <h3>New certificates</h3>${table(['Certificate', 'Holder', 'Class', 'Shares'], certs)}
    <h3>Ownership</h3>${table(OWNERS, ownershipRows(ctx, before, after))}`;
}

function convertFields(/** @type {PageContext} */ ctx) {
  const key = 'convert';
  const state = stateAt(ctx, ctx.today());
  const certs = /** @type {[string, string][]} */ (convertible(ctx, state).map((/** @type {Row} */ c) => [c.id,
    `${c.label}: ${ctx.data.stakeholders.find((s) => s.id === c.holderId)?.name || ''}, ${ctx.num(c.shares)}`]));
  const commons = /** @type {[string, string][]} */ (ctx.data.classes.filter((c) => c.kind === 'common')
    .map((c) => [c.id, c.name]));
  if (!certs.length || !commons.length) {
    return '';
  }
  return `${select(key, 'certId', 'Preferred shares', certs)}
    ${input(key, 'shares', 'Shares to convert', { type: 'number', attrs: 'min="1" step="1"' })}
    ${select(key, 'toClassId', 'Into', commons)}
    ${input(key, 'ratio', 'Common for each preferred', {
    type: 'number', attrs: 'min="0" step="any"', hint: 'blank uses the class ratio',
  })}
    ${input(key, 'date', 'Effective date', { type: 'date', value: ctx.today() })}
    ${input(key, 'note', 'Note')}`;
}

// ---------- repricing ----------
const repriceable = (/** @type {any} */ state) => [...state.grants, ...state.phantoms].filter(
  (g) => g.awardType !== 'RSU' && g.outstanding > 0,
);

function repriceBuilt(/** @type {PageContext} */ ctx, /** @type {Values} */ values) {
  const date = text(values, 'date');
  const grantId = text(values, 'grantId');
  const g = repriceable(stateAt(ctx, date)).find((x) => x.id === grantId);
  if (!g) return { entries: [], problems: ['Choose an award with units outstanding on that date.'] };
  if (text(values, 'strike') === '') return { entries: [], problems: ['Enter the new price.'] };
  if (!text(values, 'reason')) return { entries: [], problems: ['Say why the price is changing.'] };
  const strike = Number(text(values, 'strike'));
  const value = checkGrantStrike(ctx.data, {
    date, strike, awardType: g.awardType, overrideReason: text(values, 'fmvOverride'),
  });
  if (!value.ok) return { entries: [], problems: [value.message.replace('To grant anyway', 'To reprice anyway')] };
  return checked(ctx, entry(ctx, 'reprice', values, {
    grantId, strike, reason: text(values, 'reason'),
    ...(text(values, 'approvalRef') ? { approvalRef: text(values, 'approvalRef') } : {}),
    ...(value.override ? { fmvOverride: { ...value.override, by: ctx.user.email } } : {}),
  }));
}

function repricePreview(/** @type {PageContext} */ ctx, /** @type {Values} */ values) {
  const { entries: [e], problems } = repriceBuilt(ctx, values);
  if (problems.length) return '';
  const before = stateAt(ctx, String(e.date));
  const after = stateAt(ctx, String(e.date), [e]);
  const only = (/** @type {any} */ state) => ({
    grants: state.grants.filter((/** @type {Row} */ g) => g.id === e.grantId),
    phantoms: state.phantoms.filter((/** @type {Row} */ g) => g.id === e.grantId),
  });
  const rows = awardRows(ctx, only(before), only(after));
  return `${table(AWARDS, rows)}<p class="muted">The old price stays in the history. The expense estimate keeps the
    grant-date value and adds nothing for the repricing: confirm the accounting with your accountant.</p>`;
}

function repriceFields(/** @type {PageContext} */ ctx) {
  const key = 'reprice';
  const awards = /** @type {[string, string][]} */ (repriceable(stateAt(ctx, ctx.today())).map((g) => [g.id,
    `${g.label}: ${ctx.data.stakeholders.find((s) => s.id === g.holderId)?.name || ''}, `
    + `${ctx.num(g.outstanding)} at ${sharePrice(g.strike || 0)}`]));
  if (!awards.length) return '';
  return `${select(key, 'grantId', 'Award', awards)}
    ${input(key, 'strike', 'New price', { type: 'number', attrs: 'min="0" step="any"' })}
    ${input(key, 'date', 'Effective date', { type: 'date', value: ctx.today() })}
    ${input(key, 'reason', 'Reason', { attrs: 'maxlength="500"' })}
    ${input(key, 'approvalRef', 'Approval', { hint: 'consent or minutes reference' })}
    ${input(key, 'fmvOverride', 'Override reason', {
    hint: 'only if the new price is below the fair market value in effect, or none is',
  })}`;
}

/**
 * A repricing in the history: the old and new price, why, and on what approval.
 * @param {import('./types.js').CompanyData} data
 * @param {Row} e the ledger entry
 * @param {{ esc: (s: unknown) => string, price: (n: number) => string }} words
 * @returns {string} HTML
 */
export function repriceDetail(data, e, { esc, price }) {
  const grant = /** @type {Row[]} */ (data.ledger).find((x) => x.id === e.grantId);
  const state = deriveState(data, '9999-12-31');
  const held = [...state.grants, ...state.phantoms].find((g) => g.id === e.grantId);
  // missing for a repricing since voided or replaced, which never took effect
  const change = /** @type {Row[] | undefined} */ (/** @type {Row} */ (held || {}).strikeHistory)
    ?.find((h) => h.id === e.id && h.to === e.strike);
  return `${esc(grant?.label)}: ${change ? `${price(change.from)} to ` : 'to '}${price(e.strike)}. `
    + `Reason: ${esc(e.reason)}${e.approvalRef ? `. Approval: ${esc(e.approvalRef)}` : ''}`;
}

// ---------- page ----------
const ACTIONS = {
  split: {
    title: 'Stock split', form: 'stock-split', fields: splitFields, preview: splitPreview, build: splitBuilt,
    none: '', question: 'Record this stock split? Share counts and prices change from its date.',
    done: 'Split recorded.',
  },
  convert: {
    title: 'Convert preferred to common', form: 'preferred-conversion', fields: convertFields,
    preview: convertPreview, build: convertBuilt, question: 'Record this conversion?', done: 'Conversion recorded.',
    none: 'There are no preferred shares that can be converted.',
  },
  reprice: {
    title: 'Change an exercise price', form: 'option-reprice', fields: repriceFields, preview: repricePreview,
    build: repriceBuilt, question: 'Record the new price?', done: 'New price recorded.',
    none: 'There are no awards with a price to change.',
  },
};

function eventsView(/** @type {PageContext} */ ctx) {
  const asked = ctx.query().get('tab') || 'split';
  const tab = /** @type {keyof typeof ACTIONS} */ (Object.hasOwn(ACTIONS, asked) ? asked : 'split');
  const action = ACTIONS[tab];
  const fields = action.fields(ctx);
  const values = previewedValues(ctx, tab);
  const preview = values ? action.preview(ctx, values) : '';
  const tabs = TABS.map(([id, label]) => (
    `<a href="#/equity-events?tab=${id}" class="${tab === id ? 'on' : ''}">${label}</a>`
  )).join('');
  const form = fields ? `<form class="grid-form" data-form="${action.form}">${fields}
    ${preview ? `<div style="grid-column:1/-1">${preview}<p class="note">Nothing is recorded yet. Press
    "Record" to save it. If you change anything, you will see a new preview first.</p></div>` : ''}
    <button class="btn primary">${preview ? 'Record' : 'Preview'}</button></form>${problemBox(tab)}`
    : `<p class="muted">${action.none}</p>`;
  return `<div class="head"><h1>Splits and repricing</h1></div>
  <p class="muted">Changes to shares and awards already recorded. Each one is a new entry in the ledger: dates before it
  keep the old figures. This app gives no legal or tax advice: these usually need a board or stockholder approval.</p>
  <nav class="tabs" aria-label="Kind of change">${tabs}</nav>
  <section class="card"><h2>${action.title}</h2>${form}</section>`;
}

const saveEvent = (/** @type {PageContext} */ ctx, /** @type {Submission} */ submission,
  /** @type {keyof typeof ACTIONS} */ tab) => {
  const action = ACTIONS[tab];
  return previewThenRecord(ctx, submission, tab, {
    build: (values) => action.build(ctx, values), question: () => action.question, done: action.done,
  });
};

/**
 * @param {PageContext} ctx
 * @returns {import('./registry.js').Feature}
 */
export function equityEventFeature(ctx) {
  return {
    pages: { 'equity-events': () => eventsView(ctx) },
    nav: [{ group: 'Equity', page: 'equity-events', label: 'Splits & repricing', after: 'departure' }],
    forms: {
      'stock-split': (submission) => saveEvent(ctx, submission, 'split'),
      'preferred-conversion': (submission) => saveEvent(ctx, submission, 'convert'),
      'option-reprice': (submission) => saveEvent(ctx, submission, 'reprice'),
    },
    reset: forgetDrafts,
  };
}
