import { displayPrefix } from './currency.js';
import { todayLocal, addMonths } from './model.js';
import { priceDigits } from './fmt.js';
import { cashSettledHtml } from './awardViews.js';
// Printable documents built from the ledger. Each function returns a complete HTML page
// that the browser opens in a new tab, ready to print or save as PDF.
// These are working drafts for review by the company's lawyer, not legal advice.

import { renderYcSafe, ycSafeKind } from './forms/ycSafe.js';

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const n = (x) => Math.round(x).toLocaleString('en-US');
const usd = (x, d = 2) => displayPrefix() + Number(x || 0).toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: Math.max(d, 4, d >= 4 ? priceDigits(x) : 0) });
const name = (data, id) => esc(data.stakeholders.find(s => s.id === id)?.name || 'Unknown');
const today = () => todayLocal();

// Signature lines from the signatories set up for the company, or generic titles.
function signers(data, kind, fallback) {
  const list = (data.company.signatories || []).filter(s => !(s.signs || []).length || s.signs.includes(kind));
  const lines = list.slice(0, fallback.length).map(s => `${esc(s.name)}, ${esc(s.title)}`);
  return lines.length ? lines.concat(fallback.slice(lines.length)) : fallback;
}

export function page(title, body) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${esc(title)}</title><style>
  body { font: 15px/1.55 Georgia, 'Times New Roman', serif; color: #222; max-width: 760px; margin: 40px auto; padding: 0 24px; }
  h1 { font-size: 24px; text-align: center; margin: 0 0 4px; } h2 { font-size: 17px; margin: 28px 0 8px; }
  .sub { text-align: center; color: #555; margin: 0 0 28px; }
  table { width: 100%; border-collapse: collapse; margin: 12px 0; } th, td { text-align: left; padding: 6px 8px; border-bottom: 1px solid #ccc; vertical-align: top; }
  td.r, th.r { text-align: right; } .box { border: 3px double #333; padding: 32px; }
  .sig { display: grid; grid-template-columns: 1fr 1fr; gap: 40px; margin-top: 48px; } .sig div { border-top: 1px solid #333; padding-top: 6px; font-size: 13px; }
  .note { font-size: 12px; color: #666; margin-top: 36px; border-top: 1px solid #ddd; padding-top: 8px; }
  @media print { .noprint { display: none; } body { margin: 0 auto; } }
  </style></head><body><p class="noprint"><button onclick="print()">Print or save as PDF</button></p>${body}
  <p class="note">Prepared from the company's equity records on ${today()}. Review with counsel before signing or filing.</p></body></html>`;
}

export function certificateDoc(data, cert, cls) {
  const co = data.company;
  return page(`Certificate ${cert.label}`, `<div class="box">
  <h1>${esc(co.name)}</h1><p class="sub">Incorporated under the laws of the State of ${esc(co.state || '')}</p>
  <table><tr><th>Certificate</th><td>${esc(cert.label)}</td><th>Shares</th><td>${n(cert.shares)}</td></tr>
  <tr><th>Class</th><td>${esc(cls?.name)}</td><th>Issue date</th><td>${esc(cert.date)}</td></tr></table>
  <p>This certifies that <b>${name(data, cert.holderId)}</b> is the registered holder of <b>${n(cert.shares)}</b> fully paid and non-assessable shares of ${esc(cls?.name)} of ${esc(co.name)}, transferable only on the books of the company by the holder in person or by a duly authorized attorney upon surrender of this certificate properly endorsed.</p>
  <p>Price paid per share: ${usd(cert.price, 4)} · Total consideration: ${usd(cert.shares * cert.price)}</p>
  <p><i>Legend:</i> The shares represented by this certificate have not been registered under the Securities Act of 1933 and may not be sold or transferred without registration or an available exemption.</p>
  <div class="sig">${signers(data, 'certificates', ['President', 'Secretary']).map(s => `<div>${s}</div>`).join('')}</div></div>`);
}

export function grantNoticeDoc(data, grant, schedule, poolName) {
  const co = data.company;
  return page(`Option grant notice ${grant.label}`, `<h1>Notice of Stock Option Grant</h1><p class="sub">${esc(co.name)} · ${esc(poolName || 'Equity Incentive Plan')}</p>
  <table>
  <tr><th>Optionholder</th><td>${name(data, grant.holderId)}</td></tr>
  <tr><th>Grant number</th><td>${esc(grant.label)}</td></tr>
  <tr><th>Date of grant</th><td>${esc(grant.date)}</td></tr>
  <tr><th>Vesting start date</th><td>${esc(grant.vestStart)}</td></tr>
  <tr><th>Number of shares</th><td>${n(grant.shares)}</td></tr>
  <tr><th>Exercise price per share</th><td>${usd(grant.strike, 4)}</td></tr>
  <tr><th>Total exercise price</th><td>${usd(grant.shares * grant.strike)}</td></tr>
  <tr><th>Type of option</th><td>${grant.optionType === 'NSO' ? 'Non-qualified stock option' : 'Incentive stock option'}</td></tr>
  <tr><th>Expiration date</th><td>${esc(addYears(grant.date, 10))}</td></tr>
  <tr><th>Vesting</th><td>${esc(grant.months)} months${grant.cliffMonths ? `, with ${esc(grant.cliffMonths)}-month cliff` : ''}, vesting every ${esc(grant.every || 1)} month${(grant.every || 1) === 1 ? '' : 's'} thereafter, subject to continued service.</td></tr>
  </table>
  <h2>Vesting schedule</h2>
  <table><thead><tr><th>Date</th><th class="r">Shares vesting</th><th class="r">Cumulative</th></tr></thead><tbody>
  ${schedule.map(r => `<tr><td>${esc(r.date)}</td><td class="r">${n(r.shares)}</td><td class="r">${n(r.cumulative)}</td></tr>`).join('')}</tbody></table>
  <p>By signing below, the optionholder and the company agree that this option is granted under and governed by the terms of the plan and the stock option agreement.</p>
  <div class="sig"><div>For ${esc(co.name)}: ${signers(data, 'grants', ['Authorized officer'])[0]}</div><div>Optionholder</div></div>`);
}

export function boardConsentDoc(data, set, describe) {
  const co = data.company;
  const total = set.rows.reduce((a, r) => a + r.shares, 0);
  return page(`Board consent: ${set.name}`, `<h1>Action by Unanimous Written Consent of the Board of Directors</h1><p class="sub">${esc(co.name)}</p>
  <p>The undersigned, being all the directors of ${esc(co.name)}, a ${esc(co.state || '')} corporation, consent to the following resolutions without a meeting:</p>
  <h2>${set.kind === 'options' ? 'Approval of stock option grants' : 'Approval of stock issuances'}</h2>
  <p><b>Resolved</b>, that the company is authorized to ${set.kind === 'options' ? 'grant options to purchase' : 'issue and sell'} the shares listed below to the persons named, on the terms shown${set.kind === 'options' ? ', with an exercise price not less than the fair market value of the common stock on the date of grant as determined by the board' : ''};</p>
  <table><thead><tr><th>Name</th><th class="r">Shares</th><th class="r">${set.kind === 'options' ? 'Exercise price' : 'Price'}</th><th>Terms</th></tr></thead><tbody>
  ${set.rows.map(r => `<tr><td>${name(data, r.holderId)}</td><td class="r">${n(r.shares)}</td><td class="r">${usd(set.kind === 'options' ? r.strike : r.price, 4)}</td><td>${esc(describe(r))}</td></tr>`).join('')}
  </tbody><tfoot><tr><th>Total</th><th class="r">${n(total)}</th><th></th><th></th></tr></tfoot></table>
  <p><b>Resolved further</b>, that the officers of the company are authorized to take all actions and sign all documents needed to carry out these resolutions.</p>
  <div class="sig"><div>Director</div><div>Director</div></div>`);
}

export function form3921Doc(data, row, holder) {
  const co = data.company;
  return page(`Form 3921 statement: ${holder?.name || ''}`, `<h1>Exercise of an Incentive Stock Option</h1><p class="sub">Employee statement (information for Form 3921) · ${esc(co.name)}</p>
  <table>
  <tr><th>Transferor (company)</th><td>${esc(co.name)}${co.ein ? ' · EIN ' + esc(co.ein) : ''}${co.address ? '<br>' + esc(co.address) : ''}</td></tr>
  <tr><th>Employee</th><td>${esc(holder?.name)}${holder?.address ? '<br>' + esc(holder.address) : ' <i>(mailing address missing)</i>'}</td></tr>
  <tr><th>1. Date option granted</th><td>${esc(row.grantDate)}</td></tr>
  <tr><th>2. Date option exercised</th><td>${esc(row.exerciseDate)}</td></tr>
  <tr><th>3. Exercise price per share</th><td>${usd(row.exercisePrice, 4)}</td></tr>
  <tr><th>4. Fair market value per share on exercise date</th><td>${row.fmvOnExercise == null ? '<i>Missing: record a 409A value</i>' : usd(row.fmvOnExercise, 4)}</td></tr>
  <tr><th>5. Number of shares transferred</th><td>${n(row.shares)}</td></tr>
  </table>
  <p>Keep this statement for your tax records. The spread between fair market value and exercise price may matter for the alternative minimum tax.</p>`);
}

// Who holds office and who owns shares, as of a date (for banks, counterparties, registries).
export function incumbencyDoc(data, rows, asOf) {
  const co = data.company;
  const officers = data.stakeholders.filter(s => ['officer', 'executive', 'founder'].includes((s.relationship || '').toLowerCase()) && s.title);
  const directors = data.stakeholders.filter(s => (s.relationship || '').toLowerCase() === 'board member' || /director/i.test(s.title || ''));
  return page('Certificate of incumbency', `<h1>Certificate of Incumbency</h1><p class="sub">${esc(co.name)} · as of ${esc(asOf)}</p>
  <p>The undersigned officer certifies that, as of the date above, the following persons hold the positions shown and the stockholders of record hold the shares shown.</p>
  <h2>Officers</h2><table>${officers.map(s => `<tr><td>${esc(s.name)}</td><td>${esc(s.title)}</td></tr>`).join('') || '<tr><td><i>Add job titles to officers on the stakeholder page.</i></td></tr>'}</table>
  <h2>Directors</h2><table>${directors.map(s => `<tr><td>${esc(s.name)}</td></tr>`).join('') || '<tr><td><i>Mark directors with the board member relationship.</i></td></tr>'}</table>
  <h2>Stockholders of record</h2><table><thead><tr><th>Name</th><th class="r">Shares</th><th class="r">% outstanding</th></tr></thead><tbody>${rows.map(r => `<tr><td>${name(data, r.holderId)}</td><td class="r">${n(r.shares)}</td><td class="r">${(r.pct * 100).toFixed(2)}%</td></tr>`).join('')}</tbody></table>
  <div class="sig"><div>Secretary</div><div>Date</div></div>`);
}

// Minutes for the annual stockholder meeting, pre-filled with the year's equity activity.
export function minutesDoc(data, year, activity) {
  const co = data.company;
  return page(`Annual meeting minutes ${year}`, `<h1>Minutes of the Annual Meeting of Stockholders</h1><p class="sub">${esc(co.name)} · ${year}</p>
  <p>The annual meeting of stockholders was held on ____________, ${year}. A quorum being present, the meeting was called to order.</p>
  <h2>1. Election of directors</h2><p>The following were elected to serve until the next annual meeting: ________________________.</p>
  <h2>2. Ratification of equity activity during ${year}</h2>
  ${activity.length ? `<table><thead><tr><th>Date</th><th>Action</th></tr></thead><tbody>${activity.map(a => `<tr><td>${esc(a.date)}</td><td>${esc(a.text)}</td></tr>`).join('')}</tbody></table>` : '<p>No equity transactions were recorded during the year.</p>'}
  <p><b>Resolved</b>, that the issuances, grants and other actions listed above are ratified and approved.</p>
  <h2>3. Adjournment</h2><p>There being no further business, the meeting was adjourned.</p>
  <div class="sig"><div>Secretary</div><div>Chair</div></div>`);
}

// One-page summary of a SAFE or convertible note on record.
// SAFEs use Y Combinator's official post-money forms (CC BY-ND 4.0, text unmodified, blanks filled).
// Notes, and SAFEs with both a cap and a discount (YC has no such form), keep the summary below.
export function convertibleDoc(data, s) {
  const co = data.company; const note = s.kind === 'note';
  const ycKind = note ? null : ycSafeKind(s);
  if (ycKind) {
    const sg = (co.signatories || []).find(x => !(x.signs || []).length || x.signs.includes('safes') || x.signs.includes('safe')) || (co.signatories || [])[0] || co.admin || {};
    const inv = data.stakeholders.find(x => x.id === s.holderId);
    return page(`${s.label}`, renderYcSafe(ycKind, { company: co.name, investor: inv?.name, amount: s.amount, cap: s.cap, discountPct: Math.round((s.discount || 0) * 10000) / 100, date: s.date, state: co.state, signerName: sg.name, signerTitle: sg.title, investorName: inv?.name }));
  }
  return page(`${s.label} terms`, `<h1>${note ? 'Convertible Note' : 'SAFE'}: Summary of Terms</h1><p class="sub">${esc(co.name)} · ${esc(s.label)}</p>
  <table>
  <tr><th>Investor</th><td>${name(data, s.holderId)}</td></tr>
  <tr><th>${note ? 'Principal' : 'Purchase amount'}</th><td>${usd(s.amount)}</td></tr>
  <tr><th>Date</th><td>${esc(s.date)}</td></tr>
  <tr><th>Valuation cap</th><td>${s.cap ? usd(s.cap, 0) : 'None'}</td></tr>
  <tr><th>Discount</th><td>${Math.round((s.discount || 0) * 100)}%</td></tr>
  ${note ? `<tr><th>Interest</th><td>${((s.rate || 0) * 100).toFixed(1)}% per year, simple</td></tr><tr><th>Maturity</th><td>${esc(s.maturity || 'Not set')}</td></tr>` : ''}
  <tr><th>Conversion</th><td>Converts at the next priced round at the lower of the cap price and the round price less the discount${note ? ', on principal plus accrued interest' : ''}.</td></tr>
  <tr><th>Status</th><td>${esc(s.status)}</td></tr>
  </table>
  <p>This summary is generated from the company's records and doesn't replace the signed instrument.${!note ? ' Y Combinator offers no official SAFE with both a valuation cap and a discount, so no standard form is used here; have a lawyer prepare the instrument.' : ''}</p>`);
}

function addYears(date, y) { return addMonths(date, 12 * y); }

// Investor update: a dated letter with optional headline numbers, highlights, challenges and asks.
const paras = (s) => String(s || '').split(/\n{2,}|\r?\n/).map(x => x.trim()).filter(Boolean).map(x => `<p>${esc(x)}</p>`).join('');
export function investorUpdateDoc(data, u, metrics) {
  const co = data.company;
  return page(u.subject, `<h1>${esc(u.subject)}</h1><p class="sub">${esc(co.name)} · Investor update · ${esc(u.date)}</p>
  ${metrics && metrics.length ? `<h2>Key numbers</h2><table>${metrics.map(([k, v]) => `<tr><th>${esc(k)}</th><td>${esc(v)}</td></tr>`).join('')}</table>` : ''}
  ${u.highlights ? `<h2>Highlights</h2>${paras(u.highlights)}` : ''}
  ${u.lowlights ? `<h2>Challenges</h2>${paras(u.lowlights)}` : ''}
  ${u.asks ? `<h2>How you can help</h2>${paras(u.asks)}` : ''}
  <p class="note">Confidential. Sent to the company's investors only; please don't forward.</p>`);
}

// Data room bundle: a contents page followed by each chosen document, so investors get one file.
export function dataRoomDoc(data, room, sections) {
  const co = data.company;
  const bodyOf = (html) => { const m = /<body[^>]*>([\s\S]*)<\/body>/i.exec(html); return m ? m[1] : html; };
  return page(room.name, `<h1>${esc(room.name)}</h1><p class="sub">${esc(co.name)} · Data room · prepared ${esc(room.updated || room.created || '').slice(0, 10)}</p>
  <h2>Contents</h2><ol>${sections.map((s, i) => `<li><a href="#s${i}">${esc(s.title)}</a></li>`).join('')}</ol>
  ${sections.map((s, i) => `<section id="s${i}" style="page-break-before:always"><h2>${i + 1}. ${esc(s.title)}</h2>${s.html ? bodyOf(s.html) : ''}</section>`).join('')}
  <p class="note">Shared for evaluation only. Figures come from the company's ledger on the date prepared.</p>`);
}

// Written consent (board or stockholders): resolutions, then one signature block per voter with
// the response recorded in the app, and the tally against the rule that applies.
export function writtenConsentDoc(data, c, tally, nameOf) {
  const co = data.company; const board = c.body === 'board';
  const rule = tally.rule === 'unanimous' ? 'unanimous approval' : tally.rule === 'majority' ? 'approval by a majority of votes outstanding' : `approval by at least ${esc(tally.rule)}% of votes outstanding`;
  const n = (x) => Math.round(x).toLocaleString('en-US');
  return page(c.title, `<h1>Action by Written Consent of the ${board ? 'Board of Directors' : 'Stockholders'}</h1><p class="sub">${esc(co.name)} · ${esc(c.title)}</p>
  <p>The undersigned, being ${board ? 'directors' : 'holders of outstanding voting stock'} of ${esc(co.name)}, a ${esc(co.state || '')} corporation, consent to the following actions without a meeting, which require ${rule}:</p>
  ${(c.resolutions || []).map(r => `<p><b>RESOLVED,</b> ${esc(r)}</p>`).join('')}
  <p>This consent may be signed in counterparts and delivered electronically. It takes effect when the required approvals have been received.</p>
  <h2>${board ? 'Directors' : 'Stockholders'}</h2><table><tr><th>Name</th>${board ? '' : '<th>Votes</th>'}<th>Response</th><th>Date</th><th>Signature</th></tr>
  ${tally.voters.map(v => { const r = (c.responses || {})[v.holderId] || {}; return `<tr><td>${esc(nameOf(v.holderId))}</td>${board ? '' : `<td>${n(v.weight)}</td>`}<td>${r.answer === 'approve' ? 'Approves' : r.answer === 'reject' ? 'Does not approve' : ''}</td><td>${esc(r.date || '')}</td><td style="min-width:160px;border-bottom:1px solid #999"></td></tr>`; }).join('')}</table>
  <p class="note">Tally: ${n(tally.yes)} for, ${n(tally.no)} against, ${n(tally.out)} not yet responded, of ${n(tally.total)} ${board ? 'directors' : 'votes'}. Status: ${esc(tally.status)}.</p>`);
}

// Equity statement: one page per person, generated from equityStatement().
export function statementBody(data, es, name) {
  const n = (x) => Math.round(x).toLocaleString('en-US');
  const m = (x) => displayPrefix() + Number(x || 0).toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 0 });
  const p = (x) => displayPrefix() + Number(x || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 4 });
  const cls = (id) => esc(data.classes.find(c => c.id === id)?.name || '');
  return `<h2>${esc(name)} · as of ${esc(es.asOf)}</h2>
  <table><tr><th>Shares held</th><td>${n(es.shares)}${Object.keys(es.byClass).length ? ' (' + Object.entries(es.byClass).map(([id, s]) => `${n(s)} ${cls(id)}`).join(', ') + ')' : ''}</td></tr>
  <tr><th>Options outstanding</th><td>${n(es.options.outstanding)} (${n(es.options.vested)} vested, ${n(es.options.unvested)} unvested)</td></tr>
  <tr><th>Cost to exercise vested options</th><td>${m(es.options.costToExercise)}</td></tr>
  <tr><th>Value at the 409A price${es.fmv ? ` (${p(es.fmv)}${es.fmvDate ? ', ' + esc(es.fmvDate) : ''})` : ''}</th><td>${es.fmv ? `${m(es.value.sharesAtFmv + es.value.optionsAtFmv)} <small>(shares ${m(es.value.sharesAtFmv)}, options after exercise price ${m(es.value.optionsAtFmv)})</small>` : 'No 409A value on record'}</td></tr>
  <tr><th>Value at the last preferred price${es.roundPrice ? ` (${p(es.roundPrice)}${es.roundPerCommon ? ' per common share' : ''})` : ''}</th><td>${es.roundPrice ? m(es.value.sharesAtRound + es.value.optionsAtRound) : 'No priced round yet'}</td></tr></table>
  ${es.grants.length ? `<h3>Option grants</h3><table><tr><th>Grant</th><th>Type</th><th>Exercise price</th><th>Granted</th><th>Exercised</th><th>Vested</th><th>Unvested</th><th>Next vesting</th><th>Fully vested</th><th>Expires</th></tr>${es.grants.map(g => `<tr><td>${esc(g.label)}</td><td>${esc(g.type || '')}${g.offer ? ` (${esc(g.offer)})` : ''}</td><td>${p(g.strike)}</td><td>${n(g.granted)}</td><td>${n(g.exercised)}</td><td>${n(g.vested)}</td><td>${n(g.unvested)}</td><td>${g.next ? `${esc(g.next.date)} (+${n(g.next.shares)})` : g.terminatedOn ? 'Stopped ' + esc(g.terminatedOn) : '—'}</td><td>${esc(g.vestEnd)}</td><td>${esc(g.expires)}</td></tr>`).join('')}</table>` : ''}
  ${cashSettledHtml(es, { esc, n, m, p })}${es.scenarios.length ? `<h3>If the company were sold</h3><table><tr><th>Sale price</th><th>Value per common share</th><th>Your payout</th></tr>${es.scenarios.map(s => `<tr><td>${m(s.exit)}</td><td>${p(s.commonPer)}</td><td>${m(s.payout)}</td></tr>`).join('')}</table><p><small>Payouts follow the share classes' liquidation preferences and assume options in the money are exercised. They're illustrations, not promises.</small></p>` : ''}`;
}
export function equityStatementsDoc(data, items) {
  return page('Equity statements', items.map((x, i) => `<section style="${i ? 'page-break-before:always' : ''}"><h1>Equity statement</h1><p class="sub">${esc(data.company.name)}</p>${statementBody(data, x.es, x.name)}</section>`).join('') + '<p class="note">Values are estimates for information only, not tax or investment advice. Exercising options can have tax consequences; ask a tax adviser.</p>');
}
