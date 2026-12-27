import { displayPrefix } from './currency.js';
import { priceDigits } from './fmt.js';
import { awardRequestHtml, requestsHtml } from './exercisePortalView.js';
// Holder portal, page rendering. Pure functions from the holder's own snapshot to HTML strings, so they
// run in Node tests too. Imports nothing from the admin code.
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const num = (n) => Math.round(n).toLocaleString('en-US');
const money = (n, d = 2) => displayPrefix() + Number(n || 0).toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: Math.max(d, priceDigits(n)) });
const pct = (x) => (x * 100).toFixed(x > 0 && x < 0.0001 ? 4 : 2) + '%';
import { gauge, vizKey } from './viz.js';
const kpi = (label, value) => `<div class="kpi"><span>${esc(label)}</span><b>${value}</b></div>`;
const when = (ms) => ms ? new Date(ms).toISOString().slice(0, 10) : '';
const REQ_TAG = { pending: 'pending', approved: 'ok', declined: 'declined', cancelled: 'withdrawn' };
const SIG_TAG = { completed: 'signed', sent: 'sent', viewed: 'viewed', declined: 'declined', voided: 'voided', expired: 'expired', notified: 'sent', signed: 'signed' };
const REQ_LABEL = { pending: 'Waiting for the company', approved: 'Approved', declined: 'Declined', cancelled: 'Cancelled' };

function tasksHtml(tasks) {
  if (!tasks.length) return '<section class="card"><h2>Your tasks</h2><p class="muted">Nothing needs your attention right now.</p></section>';
  return `<section class="card"><h2>Your tasks</h2><table><tbody>${tasks.map(t => `<tr><td>${esc(t.date)}</td><td><b>${esc(t.title)}</b><div class="muted">${esc(t.detail)}</div></td><td class="r">${t.kind === 'sign' && t.embedded ? `<button class="btn small primary" data-portal-act="sign" data-env="${esc(t.envelopeId)}" data-signer="${esc(t.signerId)}">Sign here</button>` : ''}</td></tr>`).join('')}</tbody></table><div data-embed-for="tasks"></div></section>`;
}

function awardHtml(a, requests, view, quote) {
  const asked = requests.filter(r => r.grantId === a.id && r.status === 'pending').reduce((x, r) => x + r.shares, 0);
  const room = Math.max(0, a.exercisable - asked);
  const sched = a.schedule.length ? `<details><summary>Vesting schedule</summary><table><thead><tr><th>Date</th><th class="r">Vests</th><th class="r">Total vested</th><th></th></tr></thead><tbody>${a.schedule.map(r => `<tr><td>${esc(r.date)}</td><td class="r">${num(r.shares)}</td><td class="r">${num(r.cumulative)}</td><td>${r.done ? '<span class="tag issued">vested</span>' : ''}</td></tr>`).join('')}</tbody></table></details>` : '';
  const checked = awardRequestHtml(view, a, quote);
  const ex = checked !== null ? checked : a.canRequestExercise ? (room > 0
    ? `<form class="stack" data-portal-form="exercise" data-grant="${esc(a.id)}"><p class="muted">Ask the company to exercise some of your vested ${a.type === 'WARRANT' ? 'warrants' : 'options'}. They approve it, then tell you how to pay.</p><div class="row"><label>Units (up to ${num(room)})<input name="shares" type="number" min="1" max="${room}" step="1" value="${room}" required></label><label>Note to the company (optional)<input name="note" maxlength="500"></label></div><div class="row"><button class="btn primary">Request exercise</button><span class="muted">Cost at your price: <span data-cost-for="${esc(a.id)}">${money(room * a.strike)}</span></span></div></form>`
    : `<p class="muted">You have already asked to exercise all your vested units. See "Your exercise requests" below.</p>`) : '';
  return `<div class="card"><h2>${esc(a.label)} <span class="tag">${esc(a.typeLabel)}</span> <span class="tag info">${esc(a.status)}</span></h2>
    <div class="kpis tight">${kpi('Granted', num(a.granted))}${kpi('Vested', num(a.vested))}${kpi('Exercised', num(a.exercised))}${kpi(a.type === 'RSU' ? 'Ready to settle' : 'Exercisable now', num(a.exercisable))}${kpi('Not yet vested', num(a.unvested))}${a.type === 'RSU' ? '' : kpi('Price per unit', money(a.strike))}${a.type === 'RSU' ? '' : kpi('Cost to exercise what is vested', money(a.costToExercise))}</div>
    <p class="muted">Granted ${esc(a.date)}. Vesting starts ${esc(a.vestStart)}${a.cliffMonths ? ` with a ${esc(a.cliffMonths)}-month cliff` : ''} and finishes ${esc(a.vestEnd)}.${a.next ? ` <b>Next vest: ${num(a.next.shares)} on ${esc(a.next.date)}.</b>` : ''}${a.expires ? ` Expires ${esc(a.expires)}.` : ''}${a.windowCloses ? ` <b>Exercise window closes ${esc(a.windowCloses)}.</b>` : ''}</p>
    ${a.type === 'PHANTOM' ? '<p class="muted">Phantom units are paid in cash. They are not shares.</p>' : ''}${a.offer?.status === 'offered' ? `<p class="note">This award has not been accepted yet${a.offer.expiresOn ? `. The offer closes ${esc(a.offer.expiresOn)}` : ''}.</p>` : ''}${sched}${ex}</div>`;
}

// The holder's own place on the scale: what they own, what they have been granted, and everyone else.
// A snapshot published before it carried the total cannot give one for shares of a class that may convert at other
// than one for one, so it shows no scale; awards alone are one for one.
function scaleHtml(s) {
  const o = s.ownership;
  const total = o.fullyDiluted ?? (!o.shares && o.pctFullyDiluted > 0 ? o.options / o.pctFullyDiluted : 0);
  if (!total || !(o.pctFullyDiluted > 0)) return '';
  const held = o.asConverted ?? o.shares;
  const own = held === o.shares ? 'Shares you own' : 'Your shares, counted as common';
  const rest = Math.max(0, total - held - o.options);
  const idle = { pct: pct(o.pctFullyDiluted), name: 'Yours, fully diluted',
    val: `${num(held + o.options)} of ${num(total)} shares`, detail: `as of ${s.asOf}` };
  const segments = [
    { id: 'me', name: s.holder.name, value: held + o.options, parts: [{ k: 'common', v: held, name: own },
      { k: 'opt', v: o.options, name: 'Granted to you, not yet exercised' }] },
    { id: 'rest', name: 'Everyone else', value: rest,
      parts: [{ k: 'pool', v: rest, name: 'All other holders and the unissued pool' }] },
  ];
  const converted = held === o.shares ? '' : `<p class="muted">Your shares, counted as common: ${num(held)}. `
    + 'Some preferred shares convert into more or fewer than one common share.</p>';
  return `<section class="hero">${gauge({ total, title: 'Your place on the scale', idle, segments })}
    <div class="gauge-foot">${vizKey(['common', 'opt'])}</div>${converted}</section>`;
}

// Absent when the company has given this person no view of the cap table: a percentage would give the total away.
const percentKpis = (o) => o.pctFullyDiluted === undefined ? ''
  : kpi('Ownership (issued shares)', pct(o.pctOutstanding)) + kpi('Ownership (fully diluted)', pct(o.pctFullyDiluted));

export function dashboardHtml(view, quote = null) {
  const s = view.snapshot;
  if (!s) return '<section class="card"><h2>Nothing to show yet</h2><p class="muted">The company has not published your holdings yet. Check back soon.</p></section>';
  const o = s.ownership;
  const reqs = view.requests || [];
  const withAward = s.awards.length;
  const mine = scaleHtml(s);
  return `${tasksHtml(s.tasks)}${mine}
  <section><div class="kpis">${kpi('Shares you own', num(o.shares))}${kpi('Options and other awards', num(o.options))}${percentKpis(o)}${o.fmv ? kpi('Shares at latest 409A value', money(o.sharesValueAtFmv, 0)) : ''}</div>
  <p class="muted">As of ${esc(s.asOf)} (published ${esc(when(view.publishedAt))}). ${o.fmv ? `Latest 409A value ${money(o.fmv)} per share (${esc(o.fmvDate)}). It is an estimate for tax purposes, not a price you can sell at.` : ''}</p></section>
  ${s.certificates.length ? `<section class="card scroll"><h2>Share certificates</h2><table><thead><tr><th>Certificate</th><th>Class</th><th class="r">Shares</th><th class="r">Price paid</th><th class="r">Total paid</th><th>Issued</th><th>Vesting</th></tr></thead><tbody>${s.certificates.map(c => `<tr><td>${esc(c.label)}</td><td>${esc(c.class)}</td><td class="r">${num(c.shares)}</td><td class="r">${money(c.price)}</td><td class="r">${money(c.paid)}</td><td>${esc(c.date)}</td><td>${c.restricted ? `${num(c.restricted.vested)} vested, ${num(c.restricted.unvested)} still vesting` : 'Fully owned'}</td></tr>`).join('')}</tbody></table></section>` : ''}
  ${withAward ? `<h2>Options and awards</h2>${s.awards.map(a => awardHtml(a, reqs, view, quote)).join('')}` : ''}
  ${s.safes.length ? `<section class="card scroll"><h2>SAFEs and notes</h2><table><thead><tr><th>ID</th><th>Type</th><th class="r">Amount</th><th class="r">Valuation cap</th><th class="r">Discount</th><th>Date</th><th>Status</th></tr></thead><tbody>${s.safes.map(x => `<tr><td>${esc(x.label)}</td><td>${esc(x.kind)}</td><td class="r">${money(x.amount, 0)}</td><td class="r">${x.cap ? money(x.cap, 0) : 'None'}</td><td class="r">${x.discount ? pct(x.discount) : 'None'}</td><td>${esc(x.date)}</td><td>${esc(x.status)}</td></tr>`).join('')}</tbody></table></section>` : ''}
  ${s.elections83b.length ? `<section class="card scroll"><h2>83(b) elections</h2><p class="muted">If you bought shares that vest over time, you can choose to be taxed when you buy them instead of as they vest. The election must reach the IRS within 30 days of the purchase.</p><table><thead><tr><th>Shares</th><th>Purchased</th><th>Deadline</th><th>Status</th></tr></thead><tbody>${s.elections83b.map(e => `<tr><td>${esc(e.label)} (${num(e.shares)})</td><td>${esc(e.date)}</td><td>${esc(e.due)}</td><td><span class="tag ${/missed/.test(e.status) ? 'missed' : /late/.test(e.status) ? 'warn' : /filed/.test(e.status) ? 'ok' : 'due'}">${esc(e.status)}</span>${e.filedOn ? ` mailed ${esc(e.filedOn)}${e.tracking ? ', tracking ' + esc(e.tracking) : ''}` : ''}</td></tr>`).join('')}</tbody></table></section>` : ''}
  <section class="card"><h2>Documents and signatures</h2>
    ${s.signatures.length ? s.signatures.map(g => { const me = g.signers.find(x => x.mine); return `<div class="sign-status"><p><b>${esc(g.title)}</b> <span class="tag ${SIG_TAG[g.status] || 'draft'}">${esc(g.status === 'completed' ? 'Signed' : g.status === 'sent' ? 'Out for signature' : g.status)}</span> ${me ? `<span class="muted">your signature: ${esc(me.status)}</span>` : ''}</p><ul>${g.signers.map(x => `<li>${esc(x.name)} <span class="tag ${SIG_TAG[x.status] || 'draft'}">${esc(x.status)}</span>${x.signedAt ? ` <span class="muted">${esc(x.signedAt.slice(0, 10))}</span>` : ''}</li>`).join('')}</ul>
      <p>${g.status === 'sent' && g.delivery === 'embedded' && me && me.status === 'notified' ? `<button class="btn small primary" data-portal-act="sign" data-env="${esc(g.envelopeId)}" data-signer="${esc(me.id)}">Sign here</button> ` : ''}${g.status === 'completed' ? `<a class="btn small" href="/api/portal/sign/envelopes/${encodeURIComponent(g.envelopeId)}/files/signed">Download signed PDF</a>` : ''}</p><div data-embed-for="${esc(g.envelopeId)}"></div></div>`; }).join('') : ''}
    ${s.documents.length ? `<table><thead><tr><th>Document</th><th>Type</th><th>Date</th></tr></thead><tbody>${s.documents.map(d => `<tr><td>${esc(d.title)}<div class="muted">${esc(d.detail)}</div></td><td>${esc(d.kind)}</td><td>${esc(d.date)}</td></tr>`).join('')}</tbody></table>` : '<p class="muted">No documents yet.</p>'}</section>
  ${requestsHtml(view) ?? `<section class="card"><h2>Your exercise requests</h2>${reqs.length ? `<table><thead><tr><th>Award</th><th class="r">Units</th><th class="r">Cost</th><th>Asked</th><th>Status</th><th></th></tr></thead><tbody>${reqs.map(r => `<tr><td>${esc(r.grantLabel)}</td><td class="r">${num(r.shares)}</td><td class="r">${money(r.cost)}</td><td>${esc(when(r.createdAt))}</td><td><span class="tag ${REQ_TAG[r.status] || ''}">${esc(REQ_LABEL[r.status] || r.status)}</span>${r.decisionNote ? ` <span class="muted">${esc(r.decisionNote)}</span>` : ''}</td><td>${r.status === 'pending' ? `<button class="btn small" data-portal-act="cancel" data-id="${esc(r.id)}">Cancel</button>` : ''}</td></tr>`).join('')}</tbody></table>` : '<p class="muted">You have not asked to exercise anything.</p>'}</section>`}`;
}

// Deal rooms the company invited this person to.
const kb = (n) => n >= 1048576 ? (n / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(n / 1024)) + ' KB';
// Announcements the company published to this person, their scheduled statements and which emails they get.
export function noticesHtml(view) {
  const news = (view.announcements || []).map(a => `<section class="card"><h2>${esc(a.title)}</h2><p style="white-space:pre-wrap">${esc(a.body)}</p><p class="muted">${esc(when(a.publishedAt))}</p></section>`).join('');
  const statements = view.statements || [];
  return news + (statements.length ? `<section class="card scroll"><h2>Your statements</h2>${statements.map(statementHtml).join('')}</section>` : '');
}
const statementHtml = (s, i) => `<details${i ? '' : ' open'}><summary>Statement as of ${esc(s.asOf)}</summary>
  <table><tbody><tr><th>Shares held</th><td>${num(s.shares)}${s.classes.length ? ` (${s.classes.map(c => `${num(c.shares)} ${esc(c.name)}`).join(', ')})` : ''}</td></tr>
  <tr><th>Options outstanding</th><td>${num(s.options.outstanding)} (${num(s.options.vested)} vested, ${num(s.options.unvested)} unvested)</td></tr>
  <tr><th>Cost to exercise vested options</th><td>${money(s.options.costToExercise)}</td></tr>
  ${s.value ? `<tr><th>Estimated value at the 409A price (${money(s.fmv)}, ${esc(s.fmvDate)})</th><td>shares ${money(s.value.shares)}, options ${money(s.value.options)} after their exercise price</td></tr>` : ''}</tbody></table>
  ${s.grants.length ? `<table><thead><tr><th>Grant</th><th class="r">Granted</th><th class="r">Vested</th><th class="r">Unvested</th><th class="r">Exercise price</th><th>Next vesting</th></tr></thead><tbody>${s.grants.map(g => `<tr><td>${esc(g.label)} ${esc(g.type)}</td><td class="r">${num(g.granted)}</td><td class="r">${num(g.vested)}</td><td class="r">${num(g.unvested)}</td><td class="r">${money(g.strike)}</td><td>${g.next ? `${num(g.next.shares)} on ${esc(g.next.date)}` : 'None'}</td></tr>`).join('')}</tbody></table>` : ''}
  <p class="muted">Values are estimates, not an offer to buy and not tax advice. Confirm with your accountant or counsel.</p></details>`;
export function emailChoicesHtml(view) {
  const choices = view.emailChoices || [];
  if (!choices.length) return '';
  return `<section class="card"><h2>Emails you get</h2><form data-portal-form="email-choices">${choices.map(c => `<label class="check"><input type="checkbox" name="${esc(c.id)}" ${c.on ? 'checked' : ''}> ${esc(c.label)}</label>`).join('')}<p class="muted">Messages about offers you must answer and about your requests are always sent.</p><p class="error" role="alert"></p><button class="btn small">Save</button></form></section>`;
}

export const roomsHtml = (view) => (view.rooms || []).map(r => `<section class="card scroll"><h2>${esc(r.name)}</h2><p class="muted">${view.companyName ? `Shared with you by ${esc(view.companyName)}. ` : ''}Confidential. The company can see which files you open.</p>
    ${r.files.length ? r.folders.map(f => `<h3>${esc(f)}</h3><table><tbody>${r.files.filter(x => x.folder === f).map(x => `<tr><td class="room-file">${esc(x.filename)}<div class="muted">${kb(x.size)}, added ${esc(when(x.addedAt))}</div></td><td class="r"><button class="btn small" data-portal-act="room-file" data-room="${esc(r.id)}" data-id="${esc(x.id)}" data-name="${esc(x.filename)}" aria-label="Download ${esc(x.filename)}">Download</button></td></tr>`).join('')}</tbody></table>`).join('') : '<p class="muted">No files yet.</p>'}</section>`).join('');

// Sending documents to the company. Shown to stakeholders below their holdings, and on its own to contributors.
const UP_TAG = { pending: ['pending', 'Waiting for review'], accepted: ['ok', 'Accepted'], declined: ['declined', 'Declined'], withdrawn: ['withdrawn', 'Withdrawn'] };
export function uploadsHtml(view) {
  if (!view.canUpload) return view.guest ? '<section class="card"><h2>Send documents</h2><p class="muted">Uploads are not available right now. Please contact the company.</p></section>' : '';
  const list = view.uploads || [];
  return `<section class="card scroll"><h2>Send documents${view.companyName ? ` to ${esc(view.companyName)}` : ''}</h2><p class="muted">PDF, PNG or JPEG, up to 20 MB each. The company reviews every file. Only the company and you can see what you send.</p>
    <form class="stack" data-portal-form="upload"><label>Files<input name="files" type="file" accept=".pdf,.png,.jpg,.jpeg" multiple required></label><label>Note to the company (optional)<input name="note" maxlength="500"></label><p class="error" role="alert"></p><div class="row"><button class="btn primary">Send</button><span class="muted" role="status" data-up-status></span></div></form>
    ${list.length ? `<h2>What you have sent</h2><table><thead><tr><th>File</th><th>Sent</th><th>Status</th><th></th></tr></thead><tbody>${list.map(u => `<tr><td>${esc(u.filename)}${u.note ? `<div class="muted">${esc(u.note)}</div>` : ''}</td><td>${esc(when(u.createdAt))}</td><td><span class="tag ${UP_TAG[u.status]?.[0] || ''}">${esc(UP_TAG[u.status]?.[1] || u.status)}</span>${u.decisionNote ? ` <span class="muted">${esc(u.decisionNote)}</span>` : ''}</td><td>${u.status === 'pending' ? `<button class="btn small" data-portal-act="withdraw" data-id="${esc(u.id)}">Withdraw</button>` : ''}</td></tr>`).join('')}</tbody></table>` : ''}</section>`;
}

export function securityHtml(view, setup) {
  const t = view.twoStep || {};
  if (setup?.by === 'email') return `<section class="card narrow"><h2>Check your email</h2><p>We sent a 6-digit code to <b>${esc(setup.email || view.email)}</b>. It works for 10 minutes. Check your junk folder if you don't see it.</p><form class="stack" data-portal-form="2fa-email-enable"><label>6-digit code<input name="code" inputmode="numeric" autocomplete="one-time-code" maxlength="7" required></label><p class="error" role="alert"></p><div class="row"><button class="btn primary">Turn on</button><button type="button" class="btn" data-portal-act="2fa-email">Send a new code</button><button type="button" class="btn ghost" data-portal-act="2fa-back">Back</button></div></form></section>`;
  if (!setup && !t.enabled && t.canEmail) return `<section class="card narrow"><h2>${t.required ? 'Choose how to confirm it’s you' : 'Sign-in security'}</h2><p class="muted">${t.required ? `The company requires a second step after your password, to protect ${view.guest ? 'its documents' : 'your holdings'}.` : 'Add a second step so a stolen password is not enough to get in.'}</p>
    <div class="stack"><div><button class="btn primary" data-portal-act="2fa-start">Use an authenticator app</button><p class="muted">Recommended. Works even if someone gets into your email. Needs an app such as Google Authenticator or 1Password.</p></div><div><button class="btn" data-portal-act="2fa-email">Email me a code</button><p class="muted">Nothing to install. We send a code to ${esc(view.email)} each time you sign in.</p></div></div></section>`;
  if (setup) return `<section class="card narrow"><h2>Set up two-step sign-in</h2>${t.required ? `<p>The company requires a second step to protect ${view.guest ? 'its documents' : 'your holdings'}. It takes about a minute, and your page opens as soon as it is on.</p>` : ''}<ol class="steps"><li>Open an authenticator app (Google Authenticator, 1Password, Authy) and add an account with this key: <code class="key">${esc(setup.secret)}</code>${setup.uri ? `<br><a href="${esc(setup.uri)}">On your phone? Open your authenticator app</a>` : ''}</li><li>Type the 6-digit code it shows.</li></ol><form class="stack" data-portal-form="2fa-enable"><label>6-digit code<input name="code" inputmode="numeric" autocomplete="one-time-code" maxlength="7" required></label><p class="error" role="alert"></p><div class="row"><button class="btn primary">Turn on</button>${t.canEmail ? '<button type="button" class="btn ghost" data-portal-act="2fa-back">Back</button>' : ''}</div></form></section>`;
  return `<section class="card narrow"><h2>Sign-in security</h2>${t.enabled ? `<p>Two-step sign-in is <b>on</b>. ${t.by === 'email' ? `We email a code to ${esc(view.email)} each time you sign in.` : `You have ${esc(t.backupLeft)} backup codes left.`}</p>${t.by === 'email' ? '<p><button class="btn" data-portal-act="2fa-start">Switch to an authenticator app</button> <span class="muted">Safer: it works even if someone gets into your email.</span></p>' : ''}${t.required ? `<p class="muted">The company requires it.${t.by === 'email' ? '' : ' If you lose your phone and your backup codes, ask the company to invite you again.'}</p>` : `<form class="stack" data-portal-form="2fa-disable"><label>Password<input name="password" type="password" autocomplete="current-password" required></label><button class="btn danger">Turn off</button></form>`}` : `<p class="muted">Add a second step so a stolen password is not enough to get in.</p><button class="btn" data-portal-act="2fa-start">Set up two-step sign-in</button>`}</section>`;
}

export const backupCodesHtml = (codes) => `<section class="card narrow"><h2>Save your backup codes</h2><p>Each works once if you lose your phone. They will not be shown again.</p><pre class="codes">${codes.map(esc).join('\n')}</pre></section>`;

export function authHtml(mode, { name = '', email = '', error = '', guest = false, by = 'app' } = {}) {
  const err = `<p class="error" role="alert">${esc(error)}</p>`;
  const head = '<div class="brand big"><span class="logo"></span>Equity Ledger</div>';
  if (mode === 'invite') return `<div class="auth-card">${head}<h1>Welcome${name ? ', ' + esc(name) : ''}</h1><p class="muted">Choose a password to ${guest ? 'see and send documents' : 'open your account'} (${esc(email)}).</p><form class="stack" data-portal-form="accept"><label>Password (at least 10 characters)<input name="password" type="password" minlength="10" autocomplete="new-password" required></label><label>Confirm password<input name="confirm" type="password" minlength="10" autocomplete="new-password" required></label>${err}<button class="btn primary">Create my account</button></form></div>`;
  if (mode === 'code' && by === 'email') return `<div class="auth-card">${head}<h1>Check your email</h1><p class="muted">We sent a 6-digit code to ${esc(email)}. It works for 10 minutes. Check your junk folder if you don't see it.</p><form class="stack" data-portal-form="login-code"><label>Code<input name="code" inputmode="numeric" autocomplete="one-time-code" maxlength="7" required></label>${err}<button class="btn primary">Sign in</button><button type="button" class="btn ghost" data-portal-act="resend">Send a new code</button></form></div>`;
  if (mode === 'forgot') return `<div class="auth-card">${head}<h1>Forgot your password?</h1><p class="muted">Enter your email and we’ll send you a link to choose a new one.</p><form class="stack" data-portal-form="forgot"><label>Email<input name="email" type="email" autocomplete="username" value="${esc(email)}" required></label>${err}<button class="btn primary">Send the link</button></form><p><a href="portal.html">Back to sign in</a></p></div>`;
  if (mode === 'forgot-sent') return `<div class="auth-card">${head}<h1>Check your email</h1><p>If ${esc(email)} has an account, a link is on its way. It works once, for 30 minutes.</p><p class="muted">Nothing after a few minutes? Check your junk folder, or ask the company to send you a new invitation.</p><p><a href="portal.html">Back to sign in</a></p></div>`;
  if (mode === 'reset') return `<div class="auth-card">${head}<h1>Choose a new password</h1><form class="stack" data-portal-form="reset"><label>New password (at least 10 characters)<input name="password" type="password" minlength="10" autocomplete="new-password" required></label><label>Confirm password<input name="confirm" type="password" minlength="10" autocomplete="new-password" required></label>${err}<button class="btn primary">Save</button></form><p class="muted">This signs you out everywhere else.</p></div>`;
  if (mode === 'code') return `<div class="auth-card">${head}<h1>Enter your code</h1><p class="muted">Open your authenticator app, or use a backup code.</p><form class="stack" data-portal-form="login-code"><label>Code<input name="code" autocomplete="one-time-code" required></label>${err}<button class="btn primary">Sign in</button></form></div>`;
  if (mode === 'expired') return `<div class="auth-card">${head}<h1>Link not valid</h1>${err}<p class="muted">Ask the company to send you a new invitation.</p><p><a href="portal.html">Go to sign in</a></p></div>`;
  return `<div class="auth-card">${head}<h1>Sign in</h1><form class="stack" data-portal-form="login"><label>Email<input name="email" type="email" autocomplete="username" value="${esc(email)}" required></label><label>Password<input name="password" type="password" autocomplete="current-password" required></label>${err}<button class="btn primary">Sign in</button><button type="button" class="btn ghost" data-portal-act="forgot">Forgot password?</button></form><p class="muted">No account yet? Use the invitation link the company sent you.</p></div>`;
}
