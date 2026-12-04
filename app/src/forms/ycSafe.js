// Renders an official Y Combinator post-money SAFE (see ycSafe*.js) with only the bracketed blanks
// filled in. The form text is licensed CC BY-ND 4.0 and must not be altered; this file only
// substitutes values for the {{placeholders}} and lays the text out as HTML.
import cap from './ycSafeCap.js';
import discount from './ycSafeDiscount.js';
import mfn from './ycSafeMfn.js';

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const blank = (s, w = '_____________') => (s == null || s === '' ? w : s);
const money = (x) => Number(x || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export const YC_SAFE_FORMS = { cap, discount, mfn };

// Which official form fits the terms; null when no official form exists (cap and discount together).
export function ycSafeKind(s) {
  const hasCap = +s.cap > 0, hasDisc = +s.discount > 0;
  if (hasCap && hasDisc) return null;
  return hasCap ? 'cap' : hasDisc ? 'discount' : 'mfn';
}

// vals: {company, investor, amount, cap, discountPct, date, state, law, signerName, signerTitle, investorName, investorTitle}
export function renderYcSafe(kind, vals) {
  const f = YC_SAFE_FORMS[kind];
  const rate = vals.discountPct != null ? String(Math.round((100 - vals.discountPct) * 100) / 100) : '';
  const map = {
    company: blank(vals.company, '[Company Name]'), COMPANY_UP: String(blank(vals.company, '[COMPANY NAME]')).toUpperCase(),
    investor: blank(vals.investor, '[Investor Name]'), amount: vals.amount ? money(vals.amount) : '_____________',
    cap: vals.cap ? money(vals.cap) : '_____________', date: blank(vals.date, '[Date of Safe]'),
    state: blank(vals.state, '[State of Incorporation]'), law: blank(vals.law || vals.state, '[Governing Law Jurisdiction]'), rate: blank(rate, '[100 minus the discount]'),
  };
  const fill = (t) => esc(t).replace(/\{\{(\w+)\}\}/g, (_, k) => esc(map[k]));
  let list = false, out = '';
  const close = () => { if (list) { out += '</ul>'; list = false; } };
  f.blocks.forEach(([k, t], i) => {
    if (k === 'li') { if (!list) { out += '<ul>'; list = true; } out += `<li>${fill(t)}</li>`; return; }
    close();
    if (k === 'h2') out += `<h2>${fill(t)}</h2>`;
    else if (i === 1) out += `<h1>${fill(t)}</h1>`;
    else if (t === 'SAFE') out += '<h1>SAFE</h1>';
    else if (t.startsWith('(Simple Agreement')) out += `<p class="sub">${fill(t)}</p>`;
    else out += `<p>${fill(t)}</p>`;
  });
  close();
  const sig = `<div class="sig"><div>${fill('{{COMPANY_UP}}')}<br>By: ______________________<br>${esc(blank(vals.signerName, '[name]'))}<br>${esc(blank(vals.signerTitle, '[title]'))}<br>Address:<br>Email:</div>
  <div>INVESTOR: ${esc(blank(vals.investor, ''))}<br>By: ______________________<br>Name: ${esc(vals.investorName || '')}<br>Title: ${esc(vals.investorTitle || '')}<br>Address:<br>Email:</div></div>`;
  return `<p class="sub">${esc(f.version)} · ${esc(f.title)}</p>${out}<p>IN WITNESS WHEREOF, the undersigned have caused this Safe to be duly executed and delivered.</p>${sig}
  <p class="note">${esc(f.notice)}</p>
  <p class="note">Source: Y Combinator post-money SAFE (${esc(f.title.toLowerCase())}), ${esc(f.version)}, ${esc(f.source)}, CC BY-ND 4.0. Review with a lawyer before signing.</p>`;
}
