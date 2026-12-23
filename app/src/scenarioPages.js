// @ts-check
// "What if" pages: saved scenarios (a sale or a priced round, recomputed from the latest ledger and compared
// side by side), the round modeller and the exit payout.
import { capTable, deriveState, modelRound, proRataRights, runScenario, uid, waterfall } from './model.js';
import { roundPrice } from './money.js';

/**
 * @typedef {import('./pageContext.js').PageContext} PageContext
 * @typedef {import('./registry.js').Submission} Submission
 * @typedef {import('./registry.js').AppEvent} AppEvent
 * @typedef {import('./types.js').Scenario} Scenario
 * @typedef {Scenario['type']} Kind
 * @typedef {import('./types.js').ScenarioRunRound} RoundRun
 * @typedef {import('./types.js').ScenarioRunSale} SaleRun
 * @typedef {import('./types.js').RoundModel} RoundModel
 */

const KIND_NAME = { waterfall: 'Exit payout', round: 'Financing round' };
/** @type {(text: string) => string} */
const cell = (text) => `<td class="r">${text}</td>`;

/** @param {PageContext} ctx */
function scenariosView(ctx) {
  const { data, emptyState, query } = ctx;
  const list = [...(data.scenarios || [])].sort((a, b) => (b.created || '').localeCompare(a.created || ''));
  const type = query().get('type') === 'round' ? 'round' : 'waterfall';
  const compared = (query().get('compare') || '')
    .split(',')
    .filter(Boolean)
    .flatMap((id) => list.find((s) => s.id === id) || []);
  const none = () =>
    emptyState(
      'No scenarios saved',
      'A scenario is a what-if kept apart from the ledger: a raise, a pool top-up, an exit. Create one above.',
    );
  return (
    '<div class="head"><h1>Scenarios</h1></div>\n  <p class="muted">Save "what if" models to come back to. Each is ' +
    'worked out again from your latest records whenever you open it, so it stays current as you issue equity.</p>' +
    `\n  ${newScenarioCard(ctx, type)}\n  <section class="card scroll"><h2>Saved scenarios</h2>` +
    `${list.length ? savedTable(ctx, list, compared) : none()}</section>\n  ` +
    (compared.length ? comparison(ctx, compared) : '')
  );
}

/**
 * @param {PageContext} ctx
 * @param {Kind} type
 */
function newScenarioCard(ctx, type) {
  const today = ctx.today();
  const round = type === 'round';
  const tab = (/** @type {Kind} */ which) => (type === which ? 'on' : '');
  const fields = round
    ? '<label>New investment<input name="investment" type="number" min="1" value="5000000" required></label>' +
      '<label>Pre-money valuation<input name="preMoney" type="number" min="1" value="20000000" required></label>' +
      '<label>Unallocated pool after round %<input name="poolPct" type="number" min="0" max="50" step="0.1" ' +
      'value="10"></label><label class="check"><input type="checkbox" name="includeSafes" checked> ' +
      'Convert outstanding SAFEs and notes</label>' +
      `<label>Closing date<input name="date" type="date" value="${today}" required></label>`
    : '<label>Exit value (sale price)<input name="exitValue" type="number" min="0" value="50000000" required>' +
      '</label><label>Debt repaid first (not convertible)<input name="debt" type="number" min="0" value="0">' +
      `</label><label>Projected exit date<input name="date" type="date" value="${today}" required></label>`;
  return (
    '<section class="card"><h2>New scenario</h2>\n  <nav class="tabs" aria-label="Scenario type">' +
    `<a href="#/scenarios" class="${tab('waterfall')}">Sale of the company (exit payout)</a>` +
    `<a href="#/scenarios?type=round" class="${tab('round')}">Financing round</a></nav>\n  ` +
    `<form class="grid-form" data-form="scn-new" data-type="${type}"><label>Scenario name<input name="name" ` +
    `required value="${round ? 'Series A' : 'Exit'} - ${today}"></label>\n    ${fields}\n    ` +
    '<button class="btn primary">Save and open</button></form></section>'
  );
}

/**
 * @param {PageContext} ctx
 * @param {Scenario[]} list
 * @param {Scenario[]} compared
 */
function savedTable(ctx, list, compared) {
  const { esc, money } = ctx;
  const sale = (/** @type {Scenario} */ s) => {
    const debt = Number(s.debt) ? `, ${money(Number(s.debt))} debt` : '';
    return `${money(Number(s.exitValue))} sale${debt}`;
  };
  const summary = (/** @type {Scenario} */ s) =>
    s.type === 'round'
      ? `${money(Number(s.investment))} at ${money(Number(s.preMoney))} pre-money, ${s.poolPct || 0}% pool`
      : sale(s);
  const line = (/** @type {Scenario} */ s) =>
    `<tr><td><input type="checkbox" name="ids" value="${s.id}" aria-label="Compare ${esc(s.name)}" ` +
    `${compared.includes(s) ? 'checked' : ''}></td><td><a href="#/scenario/${s.id}">${esc(s.name)}</a></td>` +
    `<td>${KIND_NAME[s.type]}</td><td>${summary(s)}</td><td>${s.date}</td><td>` +
    `<button type="button" class="btn ghost small" data-act="scn-del" data-id="${s.id}">Delete</button></td></tr>`;
  return (
    '<form data-form="scn-compare"><table><thead><tr><th></th><th>Name</th><th>Type</th><th>Assumptions</th>' +
    `<th>Date</th><th></th></tr></thead><tbody>${list.map(line).join('')}</tbody></table>` +
    '<button class="btn small">Compare selected</button></form>'
  );
}

/**
 * @param {PageContext} ctx
 * @param {Scenario[]} compared
 */
function comparison(ctx, compared) {
  const { data, esc, holderName, money, pct, price } = ctx;
  const runs = compared.map((s) => ({ s, r: runScenario(data, s) }));
  const ids = [...new Set(runs.flatMap((x) => x.r.holders.map((h) => h.holderId)))];
  const result = (/** @type {RoundRun | SaleRun} */ r, /** @type {string} */ id) => {
    if (r.type === 'round') {
      const h = r.holders.find((y) => y.holderId === id);
      return h ? pct(h.after) : '—';
    }
    const h = r.holders.find((y) => y.holderId === id);
    return h ? money(h.payout) : '—';
  };
  const heads = runs.map(
    (x) =>
      `<th class="r">${esc(x.s.name)}<br><small class="muted">` +
      `${x.s.type === 'round' ? 'ownership after' : 'payout'}</small></th>`,
  );
  const lines = ids.map(
    (id) => `<tr><td>${holderName(id)}</td>${runs.map((x) => cell(result(x.r, id))).join('')}</tr>`,
  );
  const totals = runs.map((x) => cell(x.r.type === 'round' ? pct(x.r.newInvestorPct) : price(x.r.commonPer)));
  return (
    '<section class="card scroll"><h2>Comparison</h2><table><thead><tr><th>Stakeholder</th>' +
    `${heads.join('')}</tr></thead><tbody>\n    ${lines.join('')}\n    ` +
    `<tr><td><i>New investors / per common share</i></td>${totals.join('')}</tr></tbody></table></section>`
  );
}

/**
 * What a scenario form says, as the fields of a scenario.
 * @param {PageContext} ctx
 * @param {Kind} type
 * @param {Record<string, FormDataEntryValue>} fields
 * @param {Element} form
 */
function scenarioFields(ctx, type, fields, form) {
  const base = { name: String(fields.name || '').trim() || 'Scenario', date: String(fields.date || ctx.today()) };
  const number = (/** @type {string} */ name) => Number(fields[name]) || 0;
  if (type !== 'round') return { ...base, exitValue: number('exitValue'), debt: number('debt') };
  const includeSafes = !!(
    /** @type {HTMLInputElement | null} */ (form.querySelector('[name="includeSafes"]'))?.checked
  );
  return {
    ...base,
    investment: number('investment'),
    preMoney: number('preMoney'),
    poolPct: number('poolPct'),
    includeSafes,
  };
}

/**
 * @param {PageContext} ctx
 * @param {Scenario} s
 */
function editForm(ctx, s) {
  const fields =
    s.type === 'round'
      ? `<label>New investment<input name="investment" type="number" min="1" value="${s.investment}"></label>` +
        `<label>Pre-money valuation<input name="preMoney" type="number" min="1" value="${s.preMoney}"></label>` +
        '<label>Pool after round %<input name="poolPct" type="number" min="0" max="50" step="0.1" ' +
        `value="${s.poolPct || 0}"></label><label class="check"><input type="checkbox" name="includeSafes" ` +
        `${s.includeSafes !== false ? 'checked' : ''}> Convert SAFEs and notes</label>` +
        `<label>Closing date<input name="date" type="date" value="${s.date}"></label>`
      : `<label>Exit value<input name="exitValue" type="number" min="0" value="${s.exitValue}"></label>` +
        `<label>Debt repaid first<input name="debt" type="number" min="0" value="${s.debt || 0}"></label>` +
        `<label>Projected exit date<input name="date" type="date" value="${s.date}"></label>`;
  return (
    `<section class="card"><form class="grid-form" data-form="scn-edit" data-id="${s.id}">` +
    `<label>Name<input name="name" value="${ctx.esc(s.name)}"></label>${fields}</form></section>`
  );
}

/**
 * @param {PageContext} ctx
 * @param {string} id
 */
function scenarioView(ctx, id) {
  const { data, esc } = ctx;
  const s = (data.scenarios || []).find((x) => x.id === id);
  if (!s) return '<p>Scenario not found. <a href="#/scenarios">All scenarios</a></p>';
  const r = runScenario(data, s);
  const head =
    `<div class="head"><h1>${esc(s.name)}</h1><span class="tag">${KIND_NAME[s.type]}</span></div>` +
    '<p class="muted"><a href="#/scenarios">‹ All scenarios</a> · worked out from records dated up to ' +
    `${r.date}</p>`;
  return head + editForm(ctx, s) + (r.type === 'round' ? roundResult(ctx, r) : saleResult(ctx, r));
}

/**
 * @param {PageContext} ctx
 * @param {RoundRun} r
 */
function roundResult(ctx, r) {
  const { holderName, kpi, money, num, pct, price } = ctx;
  const model = r.round;
  const kpis = [
    kpi('Price per share', price(model.price)),
    kpi('Post-money valuation', money(model.postMoney)),
    kpi('New investor shares', num(model.newShares)),
    kpi('New investors own', pct(r.newInvestorPct)),
    kpi('Pool top-up', num(model.poolAdd)),
    kpi('Pool after round', pct(r.poolPct)),
  ].join('');
  const lines = r.holders.map(
    (h) =>
      `<tr><td>${holderName(h.holderId)}</td>${cell(pct(h.before))}${cell(pct(h.after))}` +
      `${cell(pct(h.after - h.before))}${cell(money(h.value))}</tr>`,
  );
  return (
    `<div class="kpis">${kpis}</div>\n    <section class="card scroll"><h2>Ownership before and after</h2><table>` +
    '<thead><tr><th>Stakeholder</th><th class="r">Before</th><th class="r">After</th><th class="r">Change</th>' +
    `<th class="r">Value at round price</th></tr></thead><tbody>${lines.join('')}</tbody></table>\n    ` +
    '<p><a href="#/round">Open the round modeller to record this round →</a></p></section>'
  );
}

/** @type {(c: import('./types.js').Waterfall['classPay'][number]) => string} */
const choice = (c) => (c.converted ? ' (converts)' : ' (takes preference)');

/**
 * @param {PageContext} ctx
 * @param {SaleRun} r
 */
function saleResult(ctx, r) {
  const { esc, holderName, kpi, money, pct, price } = ctx;
  const kpis = [
    kpi('Exit value', money(r.exitValue)),
    kpi('Debt repaid first', money(r.debt)),
    kpi('Left for shareholders', money(r.net)),
    kpi('Value per common share', price(r.commonPer)),
    ...r.classPay.map((c) => kpi(esc(c.cls.name), money(c.amount) + choice(c))),
  ].join('');
  const lines = r.holders.map(
    (h) => `<tr><td>${holderName(h.holderId)}</td>${cell(money(h.payout))}${cell(pct(h.share))}</tr>`,
  );
  return (
    `<div class="kpis">${kpis}</div>\n  <section class="card scroll"><h2>Payout by stakeholder</h2><table><thead>` +
    '<tr><th>Stakeholder</th><th class="r">Payout</th><th class="r">Share of proceeds</th></tr></thead>' +
    `<tbody>${lines.join('')}</tbody></table>\n  <p class="muted">Debt is paid first, then preferences by ` +
    'seniority, then the rest shared as converted. In-the-money options are assumed exercised. Outstanding SAFEs ' +
    'take the greater of their purchase amount or their as-converted share; notes are repaid with interest before ' +
    'any stock.</p></section>'
  );
}

/**
 * The round that the modeller's inputs describe.
 * @param {PageContext} ctx
 */
function modelled(ctx) {
  const { data, ui } = ctx;
  const st = deriveState(data, ui.asOf);
  const f = ui.roundForm;
  const r = modelRound(data, st, {
    preMoney: Number(f.preMoney),
    investment: Number(f.investment),
    targetPoolPct: Number(f.targetPoolPct) / 100,
    includeSafes: f.includeSafes,
  });
  return { st, f, r };
}

/** @param {PageContext} ctx */
function roundForm(ctx) {
  const { esc, ui } = ctx;
  const f = ui.roundForm;
  const check = (/** @type {string} */ name, /** @type {unknown} */ on, /** @type {string} */ label) =>
    `<label class="check"><input name="${name}" type="checkbox" ${on ? 'checked' : ''}> ${label}</label>`;
  return [
    '<section class="card"><form class="grid-form" data-form="roundinput">',
    `<label>Pre-money valuation<input name="preMoney" type="number" value="${f.preMoney}"></label>`,
    `<label>New investment<input name="investment" type="number" value="${f.investment}"></label>`,
    '<label>Unallocated pool after round %<input name="targetPoolPct" type="number" step="0.1" ' +
      `value="${f.targetPoolPct}"></label>`,
    check('includeSafes', f.includeSafes, 'Convert outstanding SAFEs'),
    check('proRataTake', f.proRataTake, 'Pro-rata holders take their full allocation'),
    `<label>New class name<input name="className" value="${esc(f.className)}"></label>`,
    `<label>Lead investor name<input name="investor" value="${esc(f.investor)}"></label>`,
  ]
    .join('\n    ')
    .concat('\n  </form></section>');
}

/**
 * @param {PageContext} ctx
 * @param {RoundModel} r
 */
function conversions(ctx, r) {
  const { esc, holderName, money, num, price } = ctx;
  const lines = r.safes.map(
    (s) =>
      `<tr><td>${esc(s.safe.label)} (${holderName(s.safe.holderId)})</td>${cell(money(s.safe.amount))}` +
      `${cell(money(s.amount))}${cell(price(s.price))}${cell(num(s.shares))}</tr>`,
  );
  return (
    '<section class="card"><h2>SAFE &amp; note conversions</h2><table><thead><tr><th>Instrument</th>' +
    '<th class="r">Principal</th><th class="r">Converting amount</th><th class="r">Conversion price</th>' +
    `<th class="r">Shares</th></tr></thead><tbody>${lines.join('')}</tbody></table></section>`
  );
}

/**
 * @param {PageContext} ctx
 * @param {ReturnType<typeof proRataRights>} pr
 * @param {boolean} take whether the table below assumes the rights are used
 */
function proRataCard(ctx, pr, take) {
  const { esc, holderName, money, num, pct, ui } = ctx;
  const lines = pr.rows.map(
    (x) =>
      `<tr><td>${holderName(x.holderId)}</td><td>${esc(x.labels.join(', '))}</td>${cell(num(x.owned))}` +
      `${cell(pct(x.pct))}${cell(num(x.maxShares))}${cell(money(x.maxAmount))}</tr>`,
  );
  const foot = (/** @type {string} */ label, /** @type {number} */ shares, /** @type {number} */ amount) =>
    `<tr><td colspan="4">${label}</td>${cell(num(shares))}${cell(money(amount))}</tr>`;
  const effect = take
    ? 'The table below assumes every holder takes it.'
    : 'Tick "Pro-rata holders take their full allocation" to see the effect below.';
  return (
    '<section class="card scroll"><h2>Pro-rata rights</h2><table><thead><tr><th>Investor</th><th>From</th>' +
    '<th class="r">Owned before new money</th><th class="r">Pro-rata %</th><th class="r">Can buy (shares)</th>' +
    `<th class="r">Can invest</th></tr></thead><tbody>\n  ${lines.join('')}</tbody>\n  <tfoot>` +
    foot('Reserved for pro-rata', pr.totalShares, pr.totalAmount) +
    foot(`Left for ${esc(ui.roundForm.investor)}`, pr.leadShares, pr.leadAmount) +
    '</tfoot></table>\n  <p class="muted">A pro-rata right lets an investor keep their stake by buying part of ' +
    'this round: their share of the company just before the new money, times the new shares. It comes out of the ' +
    `round, so the round size stays the same. ${effect}</p></section>`
  );
}

/**
 * @param {PageContext} ctx
 * @param {ReturnType<typeof modelled>} model
 * @param {ReturnType<typeof proRataRights>} pr
 * @param {boolean} take
 */
function beforeAndAfter(ctx, { st, f, r }, pr, take) {
  const { data, esc, holderName, num, pct } = ctx;
  const ct = capTable(data, st);
  const before = ct.rows.map((x) => ({ id: x.holderId, fd: x.fd }));
  const after = Object.fromEntries(before.map((x) => [x.id, x.fd]));
  for (const s of r.safes) after[s.safe.holderId] = (after[s.safe.holderId] || 0) + s.shares;
  if (take) for (const x of pr.rows) after[x.holderId] = (after[x.holderId] || 0) + x.maxShares;
  const leadShares = take ? pr.leadShares : r.newShares;
  const share = (/** @type {number} */ shares) => pct(shares / ct.fullyDiluted);
  const lines = Object.keys(after).map((id) => {
    const b = before.find((x) => x.id === id)?.fd || 0;
    const a = after[id];
    return (
      `<tr><td>${holderName(id)}</td>${cell(num(b))}${cell(share(b))}${cell(num(a))}${cell(pct(a / r.post))}` +
      `${cell(pct(a / r.post - b / ct.fullyDiluted))}</tr>`
    );
  });
  const pool = ct.poolAvailable + r.poolAdd;
  return (
    '<section class="card scroll"><h2>Ownership before and after</h2><table><thead><tr><th>Stakeholder</th>' +
    '<th class="r">Before</th><th class="r">Before %</th><th class="r">After</th><th class="r">After %</th>' +
    `<th class="r">Change</th></tr></thead><tbody>\n  ${lines.join('')}\n  ` +
    `<tr><td>${esc(f.investor)} (new)</td>${cell('0')}${cell('0.00%')}${cell(num(leadShares))}` +
    `${cell(pct(leadShares / r.post))}${cell(pct(leadShares / r.post))}</tr>\n  ` +
    `<tr><td><i>Available pool</i></td>${cell(num(ct.poolAvailable))}${cell(share(ct.poolAvailable))}` +
    `${cell(num(pool))}${cell(pct(pool / r.post))}${cell(pct(pool / r.post - ct.poolAvailable / ct.fullyDiluted))}` +
    '</tr>\n  </tbody></table></section>'
  );
}

/** @param {PageContext} ctx */
function roundView(ctx) {
  const { data, kpi, money, num, price, protectiveNote } = ctx;
  const model = modelled(ctx);
  const { st, f, r } = model;
  const pr = proRataRights(data, st, r);
  const take = !!(f.proRataTake && pr.rows.length);
  const kpis = [
    kpi('Price per share', price(r.price)),
    kpi('Post-money valuation', money(r.postMoney)),
    kpi('New investor shares', num(r.newShares)),
    kpi('Pool top-up', num(r.poolAdd)),
    kpi('SAFE conversion shares', num(r.safes.reduce((a, s) => a + s.shares, 0))),
    kpi('Post-round fully diluted', num(r.post)),
  ].join('');
  const sections = [
    roundForm(ctx),
    `<div class="kpis">${kpis}</div>`,
    r.safes.length ? conversions(ctx, r) : '',
    pr.rows.length ? proRataCard(ctx, pr, take) : '',
    beforeAndAfter(ctx, model, pr, take),
    protectiveNote(st, ['newRound', 'senior', 'charter', ...(r.poolAdd > 0 ? ['pool'] : [])]),
    '<section class="card"><p>Applying records the new share class, the investor\'s shares, SAFE conversions and ' +
      'the pool increase in the ledger, dated today.</p><button class="btn primary" data-act="applyround">' +
      'Close this round</button></section>',
  ];
  return `<div class="head"><h1>Model a priced round</h1></div>\n  ${sections.join('\n  ')}`;
}

/** @param {PageContext} ctx */
function waterfallView(ctx) {
  const { asOfBar, data, esc, holderName, kpi, money, pct, price, protectiveNote, ui } = ctx;
  const st = deriveState(data, ui.asOf);
  const w = waterfall(data, st, Number(ui.exit));
  const safeChoice = (/** @type {import('./types.js').Waterfall['safePay'][number]} */ x) =>
    x.converted ? ' (converts)' : x.safe.kind === 'note' ? ' (repaid)' : ' (cash-out)';
  const kpis = [
    kpi('Value per common share', price(w.commonPer)),
    kpi('Paid to common & options', money(w.commonPay)),
    ...w.classPay.map((c) => kpi(esc(c.cls.name), money(c.amount) + choice(c))),
    ...w.safePay.map((x) => kpi(esc(x.safe.label || 'SAFE'), money(x.amount) + safeChoice(x))),
  ].join('');
  const lines = w.holders.map(
    (h) =>
      `<tr><td>${holderName(h.holderId)}</td><td>${h.parts.map((p) => esc(p.kind)).join(', ')}</td>` +
      `${cell(money(h.total))}${cell(pct(h.total / (Number(ui.exit) || 1)))}</tr>`,
  );
  return (
    `<div class="head"><h1>Exit payout</h1>${asOfBar()}</div>\n  ${protectiveNote(st, ['sale'])}\n  ` +
    '<section class="card"><form class="grid-form" data-form="exitinput"><label>Exit value (sale price of the ' +
    `company)<input name="exit" type="number" value="${ui.exit}"></label>\n  <input type="range" ` +
    `name="exitRange" min="0" max="500000000" step="1000000" value="${ui.exit}" aria-label="Exit value slider">` +
    `</form></section>\n  <div class="kpis">${kpis}</div>\n  <section class="card scroll">` +
    '<h2>Payout by stakeholder</h2><table><thead><tr><th>Stakeholder</th><th>From</th><th class="r">Payout</th>' +
    `<th class="r">Share of exit</th></tr></thead><tbody>\n  ${lines.join('')}</tbody></table>\n  ` +
    '<p class="muted">Assumes every outstanding option is exercised if its exercise price is below the common ' +
    `value (${w.optionsInMoney} in the money), exercise cash is added to the proceeds. Each outstanding SAFE ` +
    'takes the greater of its purchase amount (ranking with preferred) or its as-converted share at its cap; ' +
    'notes are repaid with interest before any stock, or convert if that pays more.</p></section>'
  );
}

/**
 * Records the modelled round in the ledger after the person confirms it.
 * @param {PageContext} ctx
 */
async function onApplyRound(ctx) {
  const { addTx, go, price, sure, today, ui } = ctx;
  const { st, f, r } = modelled(ctx);
  if (!(await sure(`Close the round at ${price(r.price)} per share?`))) return;
  // read only now: the company may have been reloaded while the question was open
  const { data } = ctx;
  const seniority = Math.max(0, ...data.classes.map((c) => c.seniority || 0)) + 1;
  const authorized = r.newShares + r.safes.reduce((a, s) => a + s.shares, 0);
  const cls = {
    id: uid('cls'),
    name: f.className,
    kind: /** @type {const} */ ('preferred'),
    authorized,
    issuePrice: roundPrice(r.price),
    liqPref: 1,
    participating: false,
    participationCap: 0,
    seniority,
    conversionRatio: 1,
  };
  data.classes.push(cls);
  const investorId = leadInvestor(ctx, f.investor);
  const date = today();
  if (r.poolAdd > 0) {
    addTx({ type: 'pool', date, poolId: data.pools[0].id, shares: r.poolAdd, note: f.className + ' pool top-up' });
  }
  const issue = (/** @type {string} */ holderId, /** @type {number} */ shares, /** @type {object} */ rest) =>
    addTx({ type: 'issue', date, holderId, classId: cls.id, shares, ...rest });
  // a SAFE that converts into no shares records nothing: the server refuses an entry of zero shares
  for (const s of r.safes.filter((row) => row.shares > 0)) {
    issue(s.safe.holderId, s.shares, { price: roundPrice(s.price), source: 'SAFE conversion', safeId: s.safe.id });
    addTx({ type: 'safe_convert', date, safeId: s.safe.id, shares: s.shares });
  }
  const pr = proRataRights(data, st, r);
  const take = !!(f.proRataTake && pr.rows.length);
  if (take) {
    for (const x of pr.rows.filter((row) => row.maxShares > 0)) {
      issue(x.holderId, x.maxShares, { price: roundPrice(r.price), note: f.className + ' (pro-rata)' });
    }
  }
  const leadShares = take ? pr.leadShares : r.newShares;
  if (leadShares > 0) issue(investorId, leadShares, { price: roundPrice(r.price), note: f.className });
  ui.asOf = today();
  go('captable');
}

/**
 * @param {PageContext} ctx
 * @param {string} name
 * @returns {string} the id of the stakeholder of that name, added if there is none
 */
function leadInvestor(ctx, name) {
  const found = ctx.data.stakeholders.find((s) => s.name === name);
  if (found) return found.id;
  const investor = { id: uid('sh'), name, type: 'entity', relationship: 'investor', email: '' };
  ctx.data.stakeholders.push(/** @type {import('./types.js').Stakeholder} */ (investor));
  return investor.id;
}

/**
 * @param {PageContext} ctx
 * @param {HTMLElement} button
 */
async function onScenarioDelete(ctx, button) {
  if (!(await ctx.sure('Delete this scenario?'))) return;
  ctx.data.scenarios = (ctx.data.scenarios || []).filter((x) => x.id !== button.dataset.id);
  ctx.save();
  ctx.render();
}

/**
 * @param {PageContext} ctx
 * @param {Submission} submission
 */
function saveNewScenario(ctx, { form, fields }) {
  const type = /** @type {Kind} */ (form.dataset.type);
  const scenario = {
    id: uid('scn'),
    type,
    created: new Date().toISOString(),
    ...scenarioFields(ctx, type, fields, form),
  };
  (ctx.data.scenarios || (ctx.data.scenarios = [])).push(scenario);
  ctx.save();
  ctx.go('scenario/' + scenario.id);
  return false;
}

/**
 * @param {PageContext} ctx
 * @param {Submission} submission
 */
function saveComparison(ctx, { form }) {
  const ids = new FormData(form).getAll('ids');
  location.hash = ctx.withQuery('scenarios', { compare: ids.join(',') });
  return false;
}

// Forms that take effect as they are changed: submitting them does nothing more.
const submitIgnored = () => false;

/**
 * @param {PageContext} ctx
 * @param {AppEvent} event a change event of the app
 */
function onScenarioChange(ctx, event) {
  const form = event.target.closest('form');
  if (form?.dataset.form === 'scn-edit') {
    const s = (ctx.data.scenarios || []).find((x) => x.id === form.dataset.id);
    if (!s) return;
    Object.assign(s, scenarioFields(ctx, s.type, Object.fromEntries(new FormData(form)), form));
    ctx.save();
    ctx.keepFocus(ctx.render);
  }
  if (form?.dataset.form === 'roundinput') {
    const d = new FormData(form);
    Object.assign(ctx.ui.roundForm, Object.fromEntries(d));
    ctx.ui.roundForm.includeSafes = d.has('includeSafes');
    ctx.ui.roundForm.proRataTake = d.has('proRataTake');
    ctx.keepFocus(ctx.render);
  }
  if (form?.dataset.form === 'exitinput') {
    ctx.ui.exit = Number(event.target.value);
    ctx.keepFocus(ctx.render);
  }
}

/**
 * @param {PageContext} ctx
 * @param {AppEvent} event an input event of the app
 */
function onExitSlide(ctx, event) {
  if (event.target.name !== 'exitRange') return;
  ctx.ui.exit = Number(event.target.value);
  ctx.keepFocus(ctx.render);
}

/**
 * Scenarios, the round modeller and the exit payout.
 * @param {PageContext} ctx
 * @returns {import('./registry.js').Feature}
 */
export function scenarioFeature(ctx) {
  return {
    pages: {
      scenarios: () => scenariosView(ctx),
      scenario: (id) => scenarioView(ctx, id),
      round: () => roundView(ctx),
      waterfall: () => waterfallView(ctx),
    },
    parents: { scenario: 'scenarios' },
    nav: [
      { group: 'Modeling', page: 'round', label: 'Model a round', after: 'safemodel' },
      { group: 'Modeling', page: 'waterfall', label: 'Exit payout', after: 'round' },
      { group: 'Modeling', page: 'scenarios', label: 'Scenarios', after: 'sale' },
    ],
    actions: {
      applyround: () => onApplyRound(ctx),
      'scn-del': (button) => onScenarioDelete(ctx, button),
    },
    forms: {
      'scn-new': (submission) => saveNewScenario(ctx, submission),
      'scn-compare': (submission) => saveComparison(ctx, submission),
      'scn-edit': submitIgnored,
    },
    listeners: {
      change: (event) => onScenarioChange(ctx, event),
      input: (event) => onExitSlide(ctx, event),
    },
  };
}
