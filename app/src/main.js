import './style.css';
import { sharePrice } from './fmt.js';
import { todayLocal, TERMINATION_REASONS, accelerationPreview, vestingTemplates, applyVestingTemplate, checkVestingTemplate, normalizeData, ACCELERATION, describeAcceleration, AWARD_LABELS, DEFAULT_SEC_COLUMNS, SEC_COLUMNS, SEC_TABS, securityRows, filterSecurities, givenUpList, elections83b, DATA_ROOM_PRESET } from './model.js';
import { uid, deriveState, capTable, modelRound, waterfall, estimateFMV, vestingSchedule, sampleCompany, emptyCompany, milestoneDates, healthChecks, safeScenario, proFormaByClass, convertibleAmount, employeeEquity, checkDraftSet, draftSetEntries, draftImpact, nextSteps, fmvAt, sbcExpense, isoSplit, form3921, qsbsStatus, addMonths, stakeholderRefs, accessStatus, stakeholderReview, mergeStakeholders, rule701, deadlines, delawareFranchiseTax, parseCharter, SETUP_STEPS, setupProgress, fundingRounds, journey, capOverview, classOwnership, topInvestors, awardsSummary, safeTermsMix, projectedDilution, consentTally, equityStatement, TEAM_RELATIONSHIPS, runScenario, entityProfile, fundraiseSummary, OFFER_FLOW, packetStatus, PACKET_DOCS, mfnUpgrades, votingPower, proRataRights, fmvHistory, majorInvestors, infoReports, INFO_TERMS, boardComposition, BOARD_GROUPS, protectiveProvisions, PROTECTIVE_ACTIONS, promisedEquity, promisedSummary, isOpenPromise, checkPromise, promiseDraft } from './model.js';
import { certificateDoc, grantNoticeDoc, boardConsentDoc, form3921Doc, incumbencyDoc, minutesDoc, convertibleDoc, investorUpdateDoc, dataRoomDoc, writtenConsentDoc, statementBody, equityStatementsDoc, page } from './docs.js';
import { TEMPLATES, renderTemplate } from './templates.js';
import { prepareElection, electionDoc, electionDiffers, electionSteps } from './election83b.js';
import { envelopeRequest, applySignuDoc, idempotencyKey } from './esign.js';
import { sendForSignature, sendUploadedPdf, refreshSignatures, signPill, envPill, signMenuItems, statusDrawerHtml, openEmbeddedDrawer, remind, voidEnvelope, downloadSigned, whenText, fetchSignedBytes } from './signing.js';
import { docRef, fromLocalSignature, toSignuDoc, latestFor, forDocRef, sortNewest, parseDocRef, consentEffective, signerLabel, isOpen } from './signhelp.js';
import { envelopes as serverEnvelopes, syncInfo, onSignChange, ensureSync, stopSync, requestRefresh, patchEnvelope, signConfig, cachedConfig } from './signsync.js';
import { REPORTS, REPORT_CATEGORIES, runReport } from './reports.js';
import { renderBuilder, applyChange, runCustom, toCSV, newDef, saveDef, isBuilderDef } from './reportBuilder.js';
import { downloadOCF, toOCF } from './ocf.js';
import { openOcfImport } from './ocfImportUi.js';
import { openDocImport, openDocDetails } from './docImportUi.js';
import { openFillFromDocument } from './fillFromDoc.js';
import { openFormationImport, openFormationReview } from './formationImportUi.js';
import { holdersOfDoc } from './formationImport.js';
import { createDocStore } from './docStore.js';
import { createSignedStore } from './signedStore.js';
import { openSignedImport, openSignedReview, signedImportsSection, handleSignedAct } from './signedImportUi.js';
import { linksFor } from './signedImport.js';
import { exportableData, maskEin } from './docSensitive.js';
import { applyDraftToData } from './pendingImport.js';
import { dealRoomsPage, installDealRooms, resetDealRooms } from './dealRooms.js';
import { portalAdminHtml, loadPortalAdmin, handlePortalAction, handleTokenForm, handleGuestForm, uploadInboxHtml, waitingUploads } from './portalAdmin.js';
import { createCompany as storeCreateCompany, signUp, signIn, signOut, currentUser, loadData, saveData, clearData, pendingEmail, cancelPending, verifySecondStep, enableTwoStep, disableTwoStep, twoStepStatus, forgetDevice, initStore, serverMode, signupConfig, aiExtractAvailable, aiExtract, startTwoStepSetup, localDataFor, canWrite as storeCanWrite, currentCompany, currentRole, flush as storeFlush, syncStatus, pendingImport, acceptPendingImport, discardPendingImport, formationStage, pkgShareList, pkgShareCreate, pkgShareFile, pkgShareRevoke } from './store.js';
import { companiesPage, invitePage, rememberInvite, accountSecurityHtml, switcherHtml, applyReadOnly, installSyncBar, installCompanyHandlers, resetAccountUi, refreshPendingImports } from './companiesUi.js';
import { newSecret, otpauthUri } from './totp.js';
import { mergedName, lastUndoable, effectiveLedger } from './corrections.js';
import { importCompanyFile } from './companyImport.js';
import { installCorrections, undoLast, correctionTag, correctionDetail, correctionPanel } from './correctionsUi.js';
import { installUi, toast, openModal, openDrawer, closeOverlays, beforeRender, afterRender, themeToggleHtml, ICON, confirmDialog, promptDialog, openPalette, setHotkeys, openHelp, toggleTheme, toggleRail, railState, currentTheme } from './ui.js';
import { gauge, strata, positionBar, vizDefs, vizKey, installViz } from './viz.js';
import { splitHtml, installPane, showPaneDrawer, isNarrow } from './pane.js';
import { conflictHtml } from './conflictsUi.js';
import { recordDecision, decisionsFor, allDecisions, filterDecisions, decisionDay, actorOf, DECISION_SOURCES, DECISION_ACTIONS, SOURCE_LABEL, ACTION_LABEL } from './decisions.js';
import { valuationPage, handleValuationAct, handleValuationForm, onFormChange as valuationFormChange, resetValuationUi } from './valuationUi.js';
import { packagesPage, handlePackagesAct, handlePackagesForm, onPackagesChange, resetPackagesUi } from './packagesUi.js';
import { buildCatalog, resolveItems } from './packageSources.js';
import { valuationReportHtml } from './valuationReport.js';
import { checkGrantStrike, valuationAlerts, fmvTypeLabel, fmvDetail, recordFmv, FMV_TYPES } from './valuation.js';

const app = document.getElementById('app');
installUi();
installViz();
// A yes/no question in a themed dialog. The first sentence is the heading, the rest explains; a destructive
// verb makes it a danger dialog whose button repeats the verb.
function sure(message, o = {}) {
  const m = String(message).match(/^(.*?[?.])\s+(.+)$/s);
  const title = m ? m[1] : String(message), text = m ? m[2].replace(/^\((.*)\)$/, '$1') : '';
  const verb = title.split(' ')[0];
  const danger = ['Delete', 'Remove', 'Cancel', 'Void', 'Withdraw', 'Clear', 'Terminate', 'Turn', 'Give'].includes(verb);
  const label = verb === 'Cancel' ? 'Cancel it' : verb === 'Turn' ? 'Turn off' : verb === 'Give' ? 'Give up' : /^[A-Z][a-z]+$/.test(verb) ? verb : 'Confirm';
  return confirmDialog(title, { text, danger, confirmLabel: label, cancelLabel: verb === 'Cancel' ? 'Keep it' : 'Cancel', ...o });
}
// Validation messages show as error toasts instead of blocking browser alerts.
const alert = (m) => toast(m, 'error');
let user = null; // set by render() once initStore() has picked local or server mode
let data = null;
const ui = { expanded: new Set(), asOf: today(), roundForm: { preMoney: 20000000, investment: 5000000, targetPoolPct: 10, includeSafes: true, className: 'Series A Preferred', investor: 'New Lead Investor' }, exit: 50000000, fmv: { discountRate: 25, dlom: 30, scenarios: [{ name: 'Low exit', exitValue: 20000000, probability: 30, years: 4 }, { name: 'Base exit', exitValue: 80000000, probability: 50, years: 5 }, { name: 'High exit', exitValue: 250000000, probability: 20, years: 6 }] } };

function today() { return todayLocal(); }
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const num = (n) => Math.round(n).toLocaleString('en-US');
const money = (n, d = 0) => '$' + Number(n || 0).toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d });
const price = sharePrice;
const pct = (n, d = 2) => (n * 100).toFixed(d) + '%';
const holderName = (id) => esc(data.stakeholders.find(s => s.id === id)?.name
  || mergedName(data, id) || 'Unknown');
const clsName = (id) => esc(data.classes.find(c => c.id === id)?.name || '—');
function save() { saveData(user.email, data); }
function addTx(tx) { data.ledger.push({ id: uid('tx'), recorded: new Date().toISOString(), by: user.email, ...tx }); save(); }

const corrections = { data: () => data, user: () => user.email, save, render: () => render() };
installCorrections(app, corrections);

// ---------------- Routing ----------------
window.addEventListener('hashchange', render);
function route() { return (location.hash.slice(2).split('?')[0] || (user ? 'dashboard' : 'login')).split('/'); }
function query() { return new URLSearchParams(location.hash.split('?')[1] || ''); }
function go(path) { location.hash = '#/' + path; }
let nextAfterLogin = null;

function render() { const was = beforeRender(app); paneNarrow = null; renderView(); afterRender(app, was); syncPaneDrawer(); refreshStatusDrawer(); if (serverMode() && user) ensureSync(); }
function renderView() {
  user = currentUser();
  const [page, arg] = route();
  if (!user) {
    // remember the page asked for and return to it after signing in
    if (page === 'invite' && arg) { rememberInvite(arg); nextAfterLogin = 'invite/' + arg; app.innerHTML = authFrame(invitePage(arg, null)); return; }
    if (!['login', 'signup', 'verify'].includes(page) && location.hash) nextAfterLogin = location.hash.slice(2);
    document.title = 'Equity Ledger';
    if (page === 'verify' && pendingEmail()) { app.innerHTML = verifyView(arg === 'backup'); return bindVerify(arg === 'backup'); }
    app.innerHTML = page === 'signup' ? signupView() : loginView(); return bindAuth();
  }
  if (page === 'invite' && arg) { app.innerHTML = authFrame(invitePage(arg, user)); return; }
  data = normalizeData(loadData(user.email));
  if (page === 'companies') { app.innerHTML = shell('companies', companiesPage()); return; }
  if (!data) { app.innerHTML = shell('Set up', onboardingView()); applyReadOnly(app); return; }
  const views = { decisions: decisionsView, dashboard, captable, employees, issue: issueEquity, waiting: waitingView, draft: draftSet, compliance, stakeholders, stakeholder, certificates, grants, grant, safes, ledger, round, waterfall: waterfallView, valuation, settings, security, how, safemodel, documents, templates, template: templateView, deadlines: deadlinesView, setup: companySetup, raise: raiseView, rounds: financing, updates: updatesView, dataroom: dataroomView, packages: packagesView, consents: consentsView, consent: consentView, slips: slipsView, reports: reportsView, report: reportView, scenarios: scenariosView, scenario: scenarioView, entity: entityView, fundraise: fundraiseView, cofounder: cofounderView, voting: votingView, rights: rightsView, board: boardView, sale: saleView, portal: portalView, manage, 'report-builder': builderView };
  const view = views[page] || dashboard;
  app.innerHTML = shell(page, view(arg));
  applyReadOnly(app);
}

// ---------------- Auth ----------------
function authFrame(inner) {
  return `<div class="auth-page"><div class="auth-tools">${themeToggleHtml()}</div><main class="auth"><div class="auth-card"><div class="brand big"><span class="logo"></span>Equity Ledger</div>${inner}</div>
  </main><footer class="auth-note">${serverMode() ? 'Your account and company data are stored on this server, encrypted at rest. Sessions end after 12 hours without activity.' : 'Accounts live in this browser only. Passwords are stored as salted hashes.'}</footer></div>`;
}
function loginView() {
  return authFrame(`<h1>Sign in</h1>
  <form id="login" class="stack">
    <label>Email<input name="email" type="email" autocomplete="username" required></label>
    <label>Password<input name="password" type="password" autocomplete="current-password" required></label>
    <p class="error" id="err" role="alert"></p>
    <button class="btn primary" type="submit">Sign in</button>
  </form>
  <p class="muted">New here? <a href="#/signup">Create an account</a></p>`);
}
function signupView() {
  const sc = serverMode() ? signupConfig() : null;
  const invited = (() => { try { return !!sessionStorage.getItem('el_invite'); } catch { return false; } })();
  return authFrame(`<h1>Create your account</h1>
  ${sc && !sc.open && !invited ? '<p class="notice">Sign-up is closed on this server. Ask an administrator of your company for an invitation link.</p>' : ''}
  ${sc?.firstUser ? '<p class="muted">You are creating the first account on this server.</p>' : ''}
  <form id="signup" class="stack">${sc?.needsSetupToken ? '<label>Setup token <span class="muted">(SETUP_TOKEN from the server configuration)</span><input name="setupToken" type="password" autocomplete="off" required></label>' : ''}
    <label>Full name<input name="name" autocomplete="name" required></label>
    <label>Work email<input name="email" type="email" autocomplete="username" required></label>
    <label>Password <span class="muted">(${serverMode() ? 10 : 8}+ characters)</span><input name="password" type="password" autocomplete="new-password" minlength="${serverMode() ? 10 : 8}" required></label>
    <p class="error" id="err" role="alert"></p>
    <button class="btn primary" type="submit">Create account</button>
  </form>
  <p class="muted">Already have an account? <a href="#/login">Sign in</a></p>`);
}
function bindAuth() {
  const f = app.querySelector('form');
  f.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const fd = Object.fromEntries(new FormData(f));
    const btn = f.querySelector('button'); btn.disabled = true;
    try {
      const res = f.id === 'login' ? await signIn(fd) : await signUp(fd);
      if (res && res.needsCode) { go('verify'); return; }
      go(nextAfterLogin || 'dashboard'); nextAfterLogin = null; render();
    }
    catch (e) { app.querySelector('#err').textContent = e.message; btn.disabled = false; }
  });
}

// Second sign-in step: a 6-digit code, "trust this device for 30 days",
// Back, and another way in (a one-time backup code) when the phone isn't at hand.
function verifyView(backup) {
  return authFrame(backup
    ? `<h1>Enter a backup code</h1><p class="muted">Use one of the backup codes you saved when you turned on two-step sign-in. Each works once.</p>
      <form id="verify" class="stack"><label>Backup code<input name="code" autocomplete="one-time-code" required autofocus></label>
      <p class="error" id="err" role="alert"></p><button class="btn primary">Continue</button><button type="button" class="btn" data-back>Back</button></form>
      <p class="muted"><a href="#/verify">Use your authenticator app instead</a></p>`
    : `<h1>Enter your one-time code</h1><p class="muted">Open your authenticator app and type the 6-digit code for ${esc(pendingEmail())}.</p>
      <form id="verify" class="stack"><label>6-digit code<input name="code" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9 ]{6,7}" maxlength="7" required autofocus></label>
      ${serverMode() ? '' : '<label class="check"><input type="checkbox" name="trust"> Trust this device for 30 days <span class="muted">(only if no one else uses it)</span></label>'}
      <p class="error" id="err" role="alert"></p><button class="btn primary">Continue</button><button type="button" class="btn" data-back>Back</button></form>
      <p class="muted">Having problems? <a href="#/verify/backup">Use a backup code</a></p>`);
}
function bindVerify(backup) {
  const f = app.querySelector('form');
  f.querySelector('[data-back]').addEventListener('click', () => { cancelPending(); go('login'); });
  f.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const fd = new FormData(f); const btn = f.querySelector('button'); btn.disabled = true;
    try { await verifySecondStep(fd.get('code'), { trust: fd.has('trust'), recovery: backup }); go(nextAfterLogin || 'dashboard'); nextAfterLogin = null; render(); }
    catch (e) { app.querySelector('#err').textContent = e.message; btn.disabled = false; }
  });
}

// Security page: turn two-step sign-in on or off.
const setup = { secret: null, codes: null, err: '' };
function security() {
  const s = twoStepStatus(user.email);
  if (setup.codes) return `<div class="head"><h1>Security</h1></div><section class="card narrow"><h2>Two-step sign-in is on</h2>
    <p>Save these backup codes somewhere safe. Each one lets you in once if you lose your phone. They won't be shown again.</p>
    <pre class="codes">${setup.codes.join('\n')}</pre><button class="btn primary" data-act="codesdone">I've saved them</button></section>`;
  if (s.enabled) return `<div class="head"><h1>Security</h1></div><section class="card narrow"><h2>Two-step sign-in</h2>
    <p>On. Signing in asks for a 6-digit code from your authenticator app. ${s.backupLeft} backup code${s.backupLeft === 1 ? '' : 's'} left.</p>
    ${s.trustedUntil ? `<p>This device is trusted until ${s.trustedUntil}. <button class="btn small" data-act="forgetdevice">Stop trusting it</button></p>` : '<p class="muted">This device is not trusted, so every sign-in asks for a code.</p>'}
    <button class="btn danger" data-act="2fa-off">Turn off two-step sign-in</button></section>${accountSecurityHtml()}`;
  if (serverMode() && !setup.secret) {
    if (!setup.loading) { setup.loading = true; startTwoStepSetup().then(r => { setup.secret = r.secret; }).catch(e => { setup.err = e.message; }).finally(() => { setup.loading = false; render(); }); }
    return `<div class="head"><h1>Security</h1></div><section class="card narrow"><h2>Turn on two-step sign-in</h2><p class="muted">${setup.err ? esc(setup.err) : 'Preparing a setup key…'}</p></section>${accountSecurityHtml()}`;
  }
  if (!setup.secret) setup.secret = newSecret();
  const uri = otpauthUri(setup.secret, user.email);
  return `<div class="head"><h1>Security</h1></div><section class="card narrow"><h2>Turn on two-step sign-in</h2>
    <ol class="steps"><li>Open an authenticator app on your phone and choose to add an account with a setup key.</li>
    <li>Enter this key (time-based): <code class="key">${setup.secret.match(/.{1,4}/g).join(' ')}</code></li>
    <li>Type the 6-digit code the app shows.</li></ol>
    <form class="stack" data-form="2fa-on"><label>6-digit code<input name="code" inputmode="numeric" autocomplete="one-time-code" required></label><p class="error">${esc(setup.err)}</p><button class="btn primary">Turn on</button></form>
    <details><summary>Setup link</summary><p class="muted break">${esc(uri)}</p></details></section>${accountSecurityHtml()}`;
}

// ---------------- Shell ----------------
// Sidebar: every page, grouped by the job it does. NAV stays the flat list of [route, label].
const NAV_GROUPS = [
  ['Overview', [['dashboard', 'Overview']]],
  ['Ownership', [['captable', 'Ownership table'], ['voting', 'Voting power'], ['stakeholders', 'Stakeholders'], ['employees', 'Team equity'], ['slips', 'Equity statements']]],
  ['Equity', [['issue', 'Issue equity'], ['waiting', 'Equity in waiting'], ['cofounder', 'Add a co-founder'], ['certificates', 'Share certificates'], ['grants', 'Grants & awards'], ['manage', 'Manage equity'], ['safes', 'SAFEs & notes'], ['ledger', 'Transaction ledger']]],
  ['Fundraising', [['raise', 'Raise funds'], ['fundraise', 'SAFE fundraise'], ['rounds', 'Funding history'], ['updates', 'Investor updates'], ['rights', 'Investor rights'], ['dataroom', 'Deal room']]],
  ['Modeling', [['safemodel', 'Model SAFEs'], ['round', 'Model a round'], ['waterfall', 'Exit payout'], ['sale', 'Sale & acceleration'], ['scenarios', 'Scenarios'], ['valuation', 'Valuation']]],
  ['Governance', [['compliance', 'Compliance & tax'], ['deadlines', 'Deadlines'], ['consents', 'Consents'], ['decisions', 'Decisions'], ['board', 'Board of directors']]],
  ['Documents', [['documents', 'Documents'], ['packages', 'Packages'], ['templates', 'Agreement templates'], ['reports', 'Reports'], ['portal', 'Holder portal']]],
  ['Company', [['entity', 'Company profile'], ['settings', 'Share classes & plans'], ['setup', 'Company setup'], ['companies', 'Companies'], ['security', 'Security'], ['how', 'How it works']]],
];
const NAV = NAV_GROUPS.flatMap(g => g[1]);
// Detail pages light up the list page they belong to.
const NAV_PARENT = { stakeholder: 'stakeholders', grant: 'grants', draft: 'issue', template: 'templates', consent: 'consents', report: 'reports', 'report-builder': 'reports', scenario: 'scenarios' };
const initials = (name) => String(name || '?').trim().split(/\s+/).slice(0, 2).map(w => w[0] || '').join('').toUpperCase() || '?';
const MOD = /Mac|iPhone|iPad/.test(navigator.platform || '') ? '⌘' : 'Ctrl';
function shell(page, body) {
  const active = NAV_PARENT[page] || page;
  const here = NAV.find(([p]) => p === active);
  const group = NAV_GROUPS.find(g => g[1].some(([p]) => p === active));
  document.title = (here ? here[1] + ' · ' : '') + 'Equity Ledger';
  const coName = data?.company?.name || '';
  const past = ui.asOf !== today();
  const dates = data ? milestoneDates(data).slice(0, 14) : [];
  const rail = NAV_GROUPS.map(([g, items]) => `<div class="rail-group${items.some(([p]) => p === active) ? ' has-on' : ''}" data-group="${g.toLowerCase()}" role="group" aria-label="${g}">
      <a class="rail-ico" href="#/${items[0][0]}" title="${g}" aria-label="${g}">${ICON[g.toLowerCase()]}<span class="rail-gl">${g}</span></a>
      <div class="rail-fly"><p class="rail-flyh">${g}</p>${items.map(([p, l]) => `<a href="#/${p}" ${active === p ? 'class="on" aria-current="page"' : ''}>${esc(l)}</a>`).join('')}</div></div>`).join('');
  const asOf = data ? `<div class="ctx-asof${past ? ' past' : ''}" title="${past ? 'Reading the past: every figure is as it stood on this day' : 'Every figure is read as of this day'}"><span>As of</span><input type="date" name="asof" data-asof value="${ui.asOf}" aria-label="As-of date">
      <details class="pop end"><summary aria-label="Key dates" title="Key dates">${ICON.clock}</summary><div class="pop-body" role="menu"><button type="button" class="menu-item" role="menuitem" data-asof-set="${today()}"><span class="fig">${today()}</span> Today</button>${dates.length ? '<div class="menu-sep"></div>' : ''}${dates.map(m => `<button type="button" class="menu-item" role="menuitem" data-asof-set="${m.date}"><span class="fig">${m.date}</span> ${esc(m.label)}</button>`).join('')}</div></details></div>` : '';
  return `<button type="button" class="btn primary skip" data-ui="skip">Skip to content</button>${vizDefs()}
  <div class="layout"><nav class="rail side" id="side" aria-label="Pages">
    <a class="rail-brand" href="#/dashboard" aria-label="Equity Ledger, overview"><span class="logo"></span><span class="brand-name">Equity Ledger</span></a>
    <div class="rail-scroll">${rail}</div>
    <div class="rail-foot"><button type="button" class="icon-btn" data-ui="rail" aria-pressed="${railState() === 'open'}" aria-label="Keep the navigation open" title="Pin the navigation open ( [ )">${ICON.rail}</button></div></nav>
  <button type="button" class="scrim" data-act="menu" aria-label="Close navigation" tabindex="-1"></button>
  <div class="main-col"><header class="top"><button type="button" class="icon-btn menu" data-act="menu" aria-label="Open navigation" aria-controls="side" aria-expanded="false">${ICON.menu}</button>
    <div class="company">${serverMode() ? switcherHtml() + ' <span class="sync muted" role="status"></span>' : coName ? `<span class="co-chip" title="${esc(coName)}"><span class="co-avatar" aria-hidden="true">${esc(initials(coName))}</span>${esc(coName)}</span>` : ''}</div>
    <div class="crumb">${group && here && group[0] !== here[1] ? `<span>${group[0]}</span><i>/</i>` : ''}<b>${esc(here ? here[1] : page)}</b></div>
    <div class="ctx">${asOf}
      <button type="button" class="kbar" data-ui="palette" aria-label="Search pages, people and actions" aria-keyshortcuts="Control+K Meta+K">${ICON.search}<span class="kbar-t">Search or run…</span><span class="k"><kbd>${MOD}</kbd><kbd>K</kbd></span></button>
      <button type="button" class="icon-btn" data-ui="help" aria-label="Keyboard shortcuts" title="Keyboard shortcuts (?)">${ICON.help}</button>
      ${themeToggleHtml()}
      <details class="pop end user-pop"><summary aria-label="Account: ${esc(user.name)}" title="${esc(user.email)}"><span class="avatar" aria-hidden="true">${esc(initials(user.name))}</span></summary>
        <div class="pop-body" role="menu"><div class="who"><b>${esc(user.name)}</b><span>${esc(user.email)}</span></div><a class="menu-item" role="menuitem" href="#/security">Security</a><a class="menu-item" role="menuitem" href="#/companies">Companies</a><div class="menu-sep"></div><button type="button" class="menu-item" role="menuitem" data-act="signout">Sign out</button></div></details>
    </div></header>
  <main class="content" id="main" tabindex="-1">${body}</main>
  <footer class="foot">Equity Ledger · ${serverMode() ? 'data is saved to your server automatically' : 'data stays in this browser'} · open source under Apache-2.0</footer></div></div>`;
}
// The "more actions" menu on a table row: a quiet button that opens a short list. items is HTML
// made of .menu-item buttons or links (and .menu-sep dividers).
const rowMenu = (label, items) => `<details class="pop row-menu"><summary class="btn ghost small" aria-label="More actions for ${esc(label)}" title="More actions">${ICON.more}</summary><div class="pop-body" role="menu">${items}</div></details>`;
const emptyState = (title, text, actions = '') => `<div class="empty"><h2>${title}</h2><p>${text}</p>${actions ? `<div class="row">${actions}</div>` : ''}</div>`;

// ---------------- Signing status (pills, row menus, live updates) ----------------
// Server mode: envelopes come from the bridge's list route and stay current through the long-poll in signsync.js.
// Browser-only mode: they are data.signatures, refreshed by the Refresh button and a timer. Both give one shape.
const signUi = { embedding: false, deferred: false };
const sigWriter = () => storeCanWrite();
const deliveryOf = (id) => (data?.signatures || []).find(s => s.envelopeId === id)?.delivery || 'email';
const sigEnvs = () => serverMode() ? serverEnvelopes().map(e => ({ ...e, delivery: deliveryOf(e.id) })) : (data?.signatures || []).map(fromLocalSignature);
// The newest envelope of one document: sigFor('packet', packetId, 'rspa'), sigFor('safe', safeId), sigFor('template', docId, templateId).
const sigFor = (kind, recordId, docId) => latestFor(forDocRef(sigEnvs(), docRef(kind, docId ?? recordId, recordId)));
const sigLoading = () => serverMode() && syncInfo().configured && !syncInfo().loaded;
const pillOf = (env) => env ? envPill(env) : sigLoading() ? '<span class="muted">…</span>' : '<span class="muted">Not sent</span>';
const sigCell = (kind, recordId, docId) => pillOf(sigFor(kind, recordId, docId));
const menuFor = (env) => env ? signMenuItems(env, { canWrite: sigWriter(), embedded: env.delivery === 'embedded' }) : '';
const sigMenu = (kind, recordId, docId) => menuFor(sigFor(kind, recordId, docId));
// Envelopes of every document that belongs to one holder (their packets, saved agreements and SAFEs).
function holderEnvs(holderId, safes) {
  const mine = (e) => { const r = parseDocRef(e.docRef); if (!r) return false;
    if (r.kind === 'packet') return (data.packets || []).find(p => p.id === r.recordId)?.holderId === holderId;
    if (r.kind === 'template') return (data.documents || []).find(d => d.id === r.recordId)?.values?.party === holderId;
    if (r.kind === 'safe') return (safes || []).find(s => s.id === r.recordId)?.holderId === holderId;
    return false; };
  return sortNewest(sigEnvs().filter(mine));
}
// A card on a holder's page listing their documents with a signature status.
function holderSignatures(holderId, safes) {
  const list = holderEnvs(holderId, safes); if (!list.length) return '';
  return `<section class="card scroll"><h2>Signatures</h2><table><thead><tr><th>Document</th><th>Status</th><th>Updated</th><th><span class="sr">Actions</span></th></tr></thead><tbody>${list.map(e => `<tr><td>${esc(e.title)}</td><td>${envPill(e)}</td><td>${esc(whenText(e.updatedAt))}</td><td>${rowMenu(e.title, menuFor(e))}</td></tr>`).join('')}</tbody></table></section>`;
}
// The "Signatures" section of the Documents page: every envelope, newest first.
function signaturesSection() {
  const list = sortNewest(sigEnvs()), info = syncInfo();
  const live = serverMode() ? (info.configured ? (info.error ? `<span class="muted">Live updates paused: ${esc(info.error)}</span>` : info.running ? '<span class="muted">Live</span>' : '') : '<span class="muted">SignuDoc is not set up for this server.</span>') : '<button type="button" class="btn small" data-sg="refresh">Refresh</button>';
  return `<section class="card scroll"><div class="head"><h2>Signatures</h2>${live}</div>${ui.esignMsg ? `<p class="muted">${esc(ui.esignMsg)}</p>` : ''}${list.length ? `<table><thead><tr><th>Document</th><th>Status</th><th>Signers</th><th>Updated</th><th><span class="sr">Actions</span></th></tr></thead><tbody>${list.map(e => `<tr${selAttrs(e.id)}><td>${esc(e.title)}</td><td>${envPill(e)}</td><td>${(e.signers || []).map(s => `${esc(s.name || s.email)} ${signPill(s.status === 'notified' && s.viewedAt ? 'viewed' : s.status, signerLabel(s))}`).join('<br>')}</td><td>${esc(whenText(e.updatedAt))}</td><td>${rowMenu(e.title, menuFor(e))}</td></tr>`).join('')}</tbody></table>` : sigLoading() ? '<p class="muted">Loading…</p>' : '<p class="muted">Documents you send for signature are tracked here, with the signed PDF and its certificate once everyone has signed.</p>'}</section>`;
}
const signSendBtn = (kind, doc, id, embedded) => `<button type="button" class="${embedded ? 'menu-item' : 'btn small primary'}" ${embedded ? 'role="menuitem" data-delivery="embedded"' : ''} data-act="sign-send" data-kind="${kind}" data-doc="${doc}" data-id="${id}">${embedded ? 'Sign here, on this screen' : 'Send for signature'}</button>`;

// Server mode: keep the company data (data.signatures, packet documents, what the holder portal shows) in step with the
// server's status. Only owners and admins write, and only in the focused tab, so two open tabs do not race each other.
function mirrorServerEnvelopes(changed) {
  if (!serverMode() || !data || !sigWriter() || !document.hasFocus()) return;
  const before = JSON.stringify([data.signatures, data.packets]);
  // Only envelopes this company already tracks: the sender records one at send time (with how it is delivered), which a list entry cannot tell.
  for (const { next } of changed) if ((data.signatures || []).some(x => x.envelopeId === next.id)) applySignuDoc(data, toSignuDoc(next));
  if (JSON.stringify([data.signatures, data.packets]) !== before) save();
}
// A render drops any open dialog and re-puts the sticky drawer (which would reload a signing frame), so a live update
// waits while someone is signing, filling in the void dialog or typing.
function renderWhenIdle() {
  const typing = document.activeElement?.matches?.('input, textarea, select') && !document.activeElement.closest('#syncbar');
  if (signUi.embedding || document.querySelector('.modal-layer') || typing) { signUi.deferred = true; return; }
  signUi.deferred = false; render();
}
document.addEventListener('focusout', () => setTimeout(() => { if (signUi.deferred) renderWhenIdle(); }, 0));
window.addEventListener('focus', () => { if (serverMode() && data) mirrorServerEnvelopes(serverEnvelopes().map(next => ({ next }))); });
onSignChange(({ changed, messages }) => {
  if (!user || !data) return;
  mirrorServerEnvelopes(changed);
  messages.forEach(m => toast(m, 'ok'));
  if (changed.length) renderWhenIdle();
});
// The status drawer shows one envelope; keep it current after every render.
function refreshStatusDrawer() {
  const box = document.querySelector('.drawer [data-status-for]'); if (!box) return;
  const e = sigEnvs().find(x => x.id === box.dataset.statusFor);
  box.parentElement.innerHTML = statusDrawerHtml(e, { canWrite: sigWriter(), embedded: e?.delivery === 'embedded' });
}
function openStatusDrawer(id) {
  const e = sigEnvs().find(x => x.id === id); if (!e) return toast('That envelope is not listed any more.', 'error');
  openDrawer({ title: 'Signature status', html: statusDrawerHtml(e, { canWrite: sigWriter(), embedded: e.delivery === 'embedded' }), sticky: true });
}
function openVoidModal(e) {
  openModal({ title: 'Void this envelope', html: `<form class="stack" data-sg-form="void" data-env="${esc(e.id)}"><p><b>${esc(e.title)}</b> will be cancelled and its signers can no longer sign it. This cannot be undone; send a new copy if the document is still needed.</p>
    <label>Reason <span class="muted">(kept in the audit trail)</span><textarea name="reason" rows="3" maxlength="500" required></textarea></label>
    <div class="row"><button class="btn danger">Void envelope</button><button type="button" class="btn ghost" data-ui="close">Keep it</button></div></form>` });
}
// Refresh what the screen shows after a signing action.
async function refreshSigning() {
  if (serverMode()) await requestRefresh();
  else { const r = await refreshSignatures(data); if (r.updated.length) save(); }
}
async function signAction(k, id, signerId) {
  const env = sigEnvs().find(x => x.id === id);
  try {
    if (k === 'refresh') { const r = await refreshSignatures(data); if (r.updated.length) save(); toast(r.errors[0]?.message || 'Up to date.', r.errors.length ? 'error' : 'info'); render(); return; }
    if (!env) return toast('That envelope is not listed any more.', 'error');
    if (['remind', 'void', 'embed'].includes(k) && !sigWriter()) return toast('You have view-only access to this company.', 'error');
    if (k === 'status') openStatusDrawer(id);
    else if (k === 'remind') { await remind(id); toast('Reminder sent.'); }
    else if (k === 'void') openVoidModal(env);
    else if (k === 'download' || k === 'certificate') await downloadSigned(id, k);
    else if (k === 'embed') {
      const cfg = await signConfig();
      signUi.embedding = true;
      const r = await openEmbeddedDrawer(id, signerId, { title: `Sign: ${env.title}`, allowedOrigin: cfg.signudocOrigin || null });
      signUi.embedding = false;
      if (r.outcome === 'signed') toast('Signed. Thank you.'); else if (r.outcome === 'declined') toast('You declined to sign.', 'info');
      await refreshSigning().catch(() => {});
      render();
    }
  } catch (e) { signUi.embedding = false; toast(e.message, 'error'); }
}
app.addEventListener('click', (ev) => {
  const b = ev.target.closest('[data-sg]'); if (!b) return;
  ev.preventDefault(); signAction(b.dataset.sg, b.dataset.env, b.dataset.signer);
});
app.addEventListener('submit', async (ev) => {
  const f = ev.target.closest('[data-sg-form="void"]'); if (!f) return;
  ev.preventDefault(); ev.stopImmediatePropagation();
  const err = f.closest('.overlay-body')?.querySelector('[data-formerr]'), btn = f.querySelector('button:not([type])');
  const reason = String(new FormData(f).get('reason') || '').trim(); if (!reason) { if (err) err.textContent = 'Give a reason.'; return; }
  if (btn) btn.disabled = true;
  try {
    const out = await voidEnvelope(f.dataset.env, reason);
    if (serverMode()) patchEnvelope(f.dataset.env, { status: 'voided', final: true }); else { applySignuDoc(data, out); save(); }
    closeOverlays(); toast('Envelope voided.'); render(); refreshSigning().catch(() => {});
  } catch (e) { if (err) err.textContent = e.message; if (btn) btn.disabled = false; }
});

function onboardingView() {
  return `<div class="head"><h1>Welcome, ${esc(user.name)}</h1></div>
  <p class="muted">Start with an example company to explore every feature, or set up your own. Nothing is shared with anyone until you invite them.</p>
  <div class="grid2">
  <section class="card"><h2>Explore with an example</h2><p class="muted">A seed-stage company with founders, an option plan, SAFEs and a priced round already recorded. You can clear it later under Share classes &amp; plans.</p>
    <div class="row"><button class="btn primary" data-act="sample">Load example company</button></div></section>
  <section class="card"><h2>Set up your own company</h2>
    <form id="newco" class="stack" data-form="newco"><label>Company legal name<input name="name" required placeholder="Acme, Inc."></label><button class="btn">Set up my company step by step</button></form>
    <p class="muted">Setup walks through company details, the account administrator, signatories, share classes, shareholders and SAFEs, then checks everything before you start. Have your certificate of incorporation handy.</p></section></div>
  ${serverMode() && localDataFor(user.email) ? '<p class="notice">This browser has company data from the browser-only version. <button class="btn small primary" data-co-act="import">Import it</button></p>' : ''}
  ${serverMode() ? '<p class="muted">Invited to a company? Open the invitation link you were sent, or see <a href="#/companies">Companies</a>.</p>' : ''}`;
}

// Company setup: a guided onboarding in seven steps, each saved as you go. The certificate of
// incorporation text can be pasted to fill in the name, state, classes, authorized shares and par.
const COUNTRIES = ['United States', 'Canada', 'United Kingdom', 'Singapore', 'India', 'Cayman Islands', 'British Virgin Islands', 'Other'];
const CURRENCIES = ['USD', 'CAD', 'GBP', 'EUR', 'SGD', 'INR'];
const ENTITY_TYPES = ['C Corp', 'S Corp', 'LLC', 'Public benefit corporation', 'Private limited company', 'Other'];
const setupUi = { parsed: null, text: '' };
function companySetup(step) {
  const steps = SETUP_STEPS.map(([k]) => k);
  const cur = steps.includes(step) ? step : 'company';
  const i = steps.indexOf(cur);
  const pr = setupProgress(data); const c = data.company;
  const sel = (name, list, val) => `<select name="${name}">${list.map(o => `<option ${o === val ? 'selected' : ''}>${esc(o)}</option>`).join('')}</select>`;
  const nav = `<nav class="wizard" aria-label="Setup steps">${SETUP_STEPS.map(([k, l], n) => `<a href="#/setup/${k}" class="${k === cur ? 'on' : ''} ${pr.done[k] && k !== 'safes' ? 'done' : ''}"><i>${pr.done[k] && k !== 'safes' ? '✓' : n + 1}</i>${l}</a>`).join('')}</nav>`;
  const footer = `<div class="row wizard-foot">${i > 0 ? `<a class="btn" href="#/setup/${steps[i - 1]}">Back</a>` : ''}${i < steps.length - 1 ? `<a class="btn primary" href="#/setup/${steps[i + 1]}">Next</a>` : ''}</div>`;
  const st = deriveState(data, '9999-12-31');
  let body = '';
  if (cur === 'company') {
    const p = setupUi.parsed;
    body = `<h2>Company details</h2><p class="muted">Use your certificate of incorporation (also called articles of incorporation): it states the legal name, where and when the company was formed, and how many shares it may issue.</p>
    <form class="grid-form" data-form="setup-company">
      <label>Company name *<input name="name" required value="${esc(c.name)}"></label>
      <label>Country of incorporation *${sel('country', COUNTRIES, c.country || 'United States')}</label>
      <label>State or province<input name="state" value="${esc(c.state)}" placeholder="Delaware"></label>
      <label>Date of incorporation *<input name="incorporated" type="date" required value="${esc(c.incorporated)}"></label>
      <label>Currency *${sel('currency', CURRENCIES, c.currency || 'USD')}</label>
      <label>Entity type *${sel('entityType', ENTITY_TYPES, c.entityType || 'C Corp')}</label>
      <label>Federal tax ID (EIN)<input name="ein" value="${esc(c.ein)}"></label>
      <label>Registered address<input name="address" value="${esc(c.address)}"></label>
      <button class="btn primary">Save details</button></form>
    <details class="card inset" ${p ? 'open' : ''}><summary>Fill in from your certificate of incorporation</summary>
      <p class="muted">Paste the text of the certificate, or choose a scanned copy below. The name, state, share classes, authorized shares and par value are read from it; you confirm before anything is saved.</p>
      <form class="stack" data-form="setup-parse"><label>A scanned copy? Choose a PDF, PNG or JPG. Its text is read in your browser, you check what was found, and the original is filed under Documents.<input type="file" data-ocr-file accept=".pdf,.png,.jpg,.jpeg,application/pdf,image/png,image/jpeg"></label><textarea name="text" rows="10" required placeholder="The name of this corporation is …">${esc(setupUi.text)}</textarea><button class="btn">Read the certificate</button></form>
      ${p ? `<div class="scroll"><table><tbody><tr><th>Name</th><td>${esc(p.name) || '<span class="muted">not found</span>'}</td></tr><tr><th>State</th><td>${esc(p.state) || '<span class="muted">not found</span>'}</td></tr><tr><th>Total authorized</th><td>${p.totalAuthorized ? num(p.totalAuthorized) : '<span class="muted">not found</span>'}</td></tr>${p.classes.map(k => `<tr><th>${esc(k.name)}</th><td>${num(k.authorized)} authorized${k.par != null ? `, par ${price(k.par)}` : ''}</td></tr>`).join('')}</tbody></table></div>
        <div class="row"><button class="btn primary" data-act="setup-apply">Use these details</button><button class="btn ghost" data-act="setup-discard">Discard</button></div>` : ''}</details>`;
  } else if (cur === 'admin') {
    const a = c.admin || { name: user.name, email: user.email, title: '' };
    body = `<h2>Account administrator</h2><p class="muted">The person responsible for keeping the equity records current. They get the reminders on Deadlines and are named on exported records.</p>
    <form class="grid-form" data-form="setup-admin"><label>Full name *<input name="name" required value="${esc(a.name)}"></label><label>Email *<input name="email" type="email" required value="${esc(a.email)}"></label><label>Job title<input name="title" value="${esc(a.title)}" placeholder="Chief Executive Officer"></label><label>Phone<input name="phone" value="${esc(a.phone)}"></label><button class="btn primary">Save administrator</button></form>`;
  } else if (cur === 'signatories') {
    const list = c.signatories || [];
    body = `<h2>Signatories</h2><p class="muted">Officers who sign share certificates, grant notices and board consents. Their names and titles appear on the signature lines of generated documents.</p>
    ${list.length ? `<div class="scroll"><table><thead><tr><th>Name</th><th>Title</th><th>Email</th><th>Signs</th><th></th></tr></thead><tbody>${list.map((s, n) => `<tr><td>${esc(s.name)}</td><td>${esc(s.title)}</td><td>${esc(s.email)}</td><td>${esc((s.signs || []).join(', ')) || 'Everything'}</td><td><button class="btn ghost small" data-act="setup-delsig" data-i="${n}">Remove</button></td></tr>`).join('')}</tbody></table></div>` : '<p class="muted">No signatories yet.</p>'}
    <form class="grid-form" data-form="setup-sig"><label>Name *<input name="name" required></label><label>Title *<input name="title" required placeholder="President"></label><label>Email<input name="email" type="email"></label>
      <label class="check"><input type="checkbox" name="certs" checked> Share certificates</label><label class="check"><input type="checkbox" name="grants" checked> Option grants</label><label class="check"><input type="checkbox" name="consents" checked> Board consents</label><button class="btn primary">Add signatory</button></form>`;
  } else if (cur === 'classes') {
    body = `<h2>Share classes</h2><p class="muted">Each class of stock the certificate of incorporation authorizes, with its authorized count and par value. Par value also drives the Delaware franchise tax estimate.</p>
    <div class="scroll"><table><thead><tr><th>Class</th><th>Kind</th><th class="r">Authorized</th><th class="r">Issued</th><th class="r">Par value</th><th class="r">Issue price</th><th></th></tr></thead><tbody>${data.classes.map(k => `<tr><td>${esc(k.name)}</td><td>${k.kind}</td><td class="r">${num(k.authorized)}</td><td class="r">${num(st.certs.filter(x => x.classId === k.id).reduce((a, x) => a + x.shares, 0))}</td><td class="r">${k.par != null ? price(k.par) : '—'}</td><td class="r">${price(k.issuePrice)}</td><td><details><summary class="btn small">Edit</summary><form class="row" data-form="setup-classedit" data-id="${k.id}"><label class="asof">Authorized <input name="authorized" type="number" min="1" value="${k.authorized}"></label><label class="asof">Par <input name="par" type="number" step="any" min="0" value="${k.par ?? ''}"></label><button class="btn small">Save</button></form></details></td></tr>`).join('')}</tbody></table></div>
    <form class="grid-form" data-form="cls"><label>Name *<input name="name" required placeholder="Series Seed Preferred"></label><label>Kind<select name="kind"><option value="common">Common</option><option value="preferred">Preferred</option></select></label><label>Authorized shares *<input name="authorized" type="number" min="1" required></label><label>Par value per share<input name="par" type="number" step="any" min="0" value="0.00001"></label><label>Original issue price<input name="issuePrice" type="number" step="any" min="0" value="0.0001"></label><label>Liquidation preference (x)<input name="liqPref" type="number" step="0.1" value="1"></label><input type="hidden" name="participationCap" value="0"><input type="hidden" name="seniority" value="${data.classes.length}"><input type="hidden" name="conversionRatio" value="1"><button class="btn primary">Add class</button></form>`;
  } else if (cur === 'shareholders') {
    const commonId = data.classes.find(k => k.kind === 'common')?.id;
    body = `<h2>Shareholders</h2><p class="muted">Everyone who already holds shares, starting with the founders. Each row becomes a stakeholder and a numbered certificate in the ledger. Options and the equity plan can be added later on Option grants.</p>
    <form class="grid-form" data-form="setup-holder">
      <label>Existing stakeholder<select name="holderId"><option value="">New person or entity…</option>${data.stakeholders.map(s => `<option value="${s.id}">${esc(s.name)}</option>`).join('')}</select></label>
      <label>Name (if new)<input name="name"></label><label>Email<input name="email" type="email"></label>
      <label>Type<select name="type"><option value="individual">Individual</option><option value="entity">Entity</option></select></label>
      <label>Relationship<select name="relationship">${RELATIONSHIPS.map(r => `<option>${r}</option>`).join('')}</select></label>
      <label>Share class<select name="classId">${data.classes.map(k => `<option value="${k.id}" ${k.id === commonId ? 'selected' : ''}>${esc(k.name)}</option>`).join('')}</select></label>
      <label>Shares *<input name="shares" type="number" min="1" required></label><label>Price per share<input name="price" type="number" step="any" min="0" value="0.0001"></label>
      <label>Issue date *<input name="date" type="date" required value="${esc(c.incorporated || today())}"></label><button class="btn primary">Add shareholder</button></form><p class="error" id="formerr"></p>
    <section class="card inset">${certTable(st.certs)}</section>`;
  } else if (cur === 'safes') {
    body = `<h2>SAFEs and convertible notes (optional)</h2><p class="muted">Record any SAFEs or notes already signed so they show up in round modelling. Skip this if there are none.</p>
    ${st.safes.length ? safeTable(st.safes) : '<p class="muted">None recorded.</p>'}
    <form class="grid-form" data-form="safe"><label>Type<select name="kind"><option value="safe">SAFE</option><option value="note">Convertible note</option></select></label><label>Investor<select name="holderId" required>${holderOptions()}</select></label><label>Amount<input name="amount" type="number" min="1" required></label><label>Valuation cap<input name="cap" type="number" min="0"></label><label>Discount %<input name="discount" type="number" min="0" max="99" value="0"></label><label>Date<input name="date" type="date" value="${today()}"></label><label>Interest % (notes)<input name="rate" type="number" min="0" step="0.1" value="0"></label><label>Maturity (notes)<input name="maturity" type="date"></label><button class="btn primary">Add</button></form>
    <p class="muted">The investor must exist first: add them on the Shareholders step or on Stakeholders.</p>`;
  } else {
    const ct = capTable(data, deriveState(data, today()));
    body = `<h2>Review</h2>
    <div class="kpis">${kpi('Steps complete', `${pr.complete} of ${pr.of}`)}${kpi('Stakeholders', data.stakeholders.length)}${kpi('Shares outstanding', num(ct.outstanding))}${kpi('Fully diluted', num(ct.fullyDiluted))}${kpi('SAFEs & notes', st.safes.length)}</div>
    <div class="scroll"><table><tbody>
      <tr><th>Company</th><td>${esc(c.name)} · ${esc(c.entityType || '')} · ${esc([c.state, c.country].filter(Boolean).join(', '))} · incorporated ${esc(c.incorporated || '—')} · ${esc(c.currency || 'USD')}</td></tr>
      <tr><th>Administrator</th><td>${c.admin ? `${esc(c.admin.name)} (${esc(c.admin.email)})` : '—'}</td></tr>
      <tr><th>Signatories</th><td>${(c.signatories || []).map(s => `${esc(s.name)}, ${esc(s.title)}`).join('; ') || '—'}</td></tr>
      <tr><th>Share classes</th><td>${data.classes.map(k => `${esc(k.name)}: ${num(k.authorized)} authorized`).join('; ')}</td></tr></tbody></table></div>
    ${pr.problems.length ? `<ul class="issues">${pr.problems.map(p => `<li class="warning"><b>fix</b> ${esc(p.text)} <a href="#/setup/${p.step}">Go to step</a></li>`).join('')}</ul>` : '<p><span class="tag issued">Everything checks out</span></p>'}
    <div class="row"><button class="btn primary" data-act="setup-finish" ${pr.ready ? '' : 'disabled'}>${data.setupDone ? 'Setup finished on ' + esc(data.setupDone) : 'Finish setup'}</button>${pr.ready ? '' : '<span class="muted">Fix the items above to finish.</span>'}</div>`;
  }
  return `<div class="head"><h1>Company setup</h1><span class="muted">${pr.complete} of ${pr.of} required steps done</span></div>
  <div class="wizard-wrap">${nav}<section class="card wizard-body">${body}${footer}</section></div>`;
}

// ---------------- Pages ----------------
// The as-of date is one dial in the context bar, so the page heads no longer carry their own.
const asOfBar = () => '';

// ---- Ownership graphics: model rows turned into the shapes viz.js draws ----
const rawName = (id) => data.stakeholders.find(s => s.id === id)?.name || 'Unknown';
// Colour means the kind of security: grey for common, blues for preferred in order of seniority.
function classKinds() {
  const m = {}; let c = 0, p = 0;
  for (const x of data.classes.filter(x => x.kind !== 'preferred')) m[x.id] = c++ ? 'common-2' : 'common';
  for (const x of data.classes.filter(x => x.kind === 'preferred').sort((a, b) => (a.seniority || 0) - (b.seniority || 0))) m[x.id] = 'pref-' + Math.min(4, ++p);
  return m;
}
function rowParts(r, kinds) {
  return [...data.classes.filter(c => (r.byClass?.[c.id] || 0) > 0).map(c => ({ k: kinds[c.id], v: r.byClass[c.id], name: c.name })), ...(r.options > 0 ? [{ k: 'opt', v: r.options, name: 'Granted, unexercised' }] : [])];
}
const rowKind = (r, kinds) => (r ? rowParts(r, kinds).sort((a, b) => b.v - a.v)[0]?.k : '') || 'common';
function ownershipSegments(ct, max = 14) {
  const kinds = classKinds(); const rows = ct.rows.filter(r => r.fd > 0);
  const head = rows.length > max ? rows.slice(0, max - 1) : rows, tail = rows.slice(head.length);
  const segs = head.map(r => ({ id: r.holderId, name: rawName(r.holderId), href: '#/stakeholder/' + r.holderId, value: r.fd, parts: rowParts(r, kinds) }));
  if (tail.length) {
    const by = {}; for (const r of tail) for (const p of rowParts(r, kinds)) (by[p.k] = by[p.k] || { ...p, v: 0 }).v += p.v;
    segs.push({ id: '__rest', name: `${tail.length} smaller holders`, href: '#/captable', value: tail.reduce((a, r) => a + r.fd, 0), parts: Object.values(by) });
  }
  if (ct.poolAvailable > 0) segs.push({ id: '__pool', name: 'Unissued pool', href: '#/settings', value: ct.poolAvailable, parts: [{ k: 'pool', v: ct.poolAvailable, name: 'Reserved, not yet granted' }] });
  return segs;
}
function classSegments(ct) {
  const kinds = classKinds();
  const segs = data.classes.filter(c => ct.classTotals[c.id] > 0).map(c => ({ id: c.id, name: c.name, value: ct.classTotals[c.id], parts: [{ k: kinds[c.id], v: ct.classTotals[c.id], name: c.kind === 'preferred' ? 'Preferred, issued' : 'Common, issued' }] }));
  if (ct.optionsOut > 0) segs.push({ id: '__opt', name: 'Options outstanding', value: ct.optionsOut, parts: [{ k: 'opt', v: ct.optionsOut, name: 'Granted, unexercised' }] });
  if (ct.poolAvailable > 0) segs.push({ id: '__pool', name: 'Unissued pool', value: ct.poolAvailable, parts: [{ k: 'pool', v: ct.poolAvailable, name: 'Reserved, not yet granted' }] });
  return segs;
}
// The same table read on every day the ledger changed: one layer per holder, oldest at the bottom.
function strataData() {
  const kinds = classKinds();
  let dates = [...new Set(effectiveLedger(data).map(t => t.date))].filter(d => d && d <= today()).sort();
  if (dates.length > 80) { const step = Math.ceil(dates.length / 80); dates = dates.filter((d, i) => i % step === 0 || i === dates.length - 1); }
  const snaps = dates.map(date => ({ date, ct: capTable(data, deriveState(data, date)) })).filter(x => x.ct.fullyDiluted > 0);
  if (snaps.length < 2) return null;
  const last = snaps[snaps.length - 1].ct;
  const order = []; for (const x of snaps) for (const r of x.ct.rows) if (r.fd > 0 && !order.includes(r.holderId)) order.push(r.holderId);
  const big = new Set(last.rows.slice(0, 8).map(r => r.holderId));
  const layers = order.filter(id => big.has(id)).map(id => ({ id, name: rawName(id), k: rowKind(last.rows.find(r => r.holderId === id), kinds) }));
  const rest = order.filter(id => !big.has(id));
  if (rest.length) layers.push({ id: '__rest', name: `${rest.length} other holder${rest.length === 1 ? '' : 's'}`, k: 'common-2' });
  layers.push({ id: '__pool', name: 'Unissued pool', k: 'pool' });
  const labels = Object.fromEntries(milestoneDates(data).map(m => [m.date, m.label]));
  const points = snaps.map(({ date, ct }) => {
    const values = { __pool: ct.poolAvailable, __rest: 0 };
    for (const r of ct.rows) { if (big.has(r.holderId)) values[r.holderId] = r.fd; else values.__rest += r.fd; }
    return { date, label: labels[date] || '', values, total: ct.fullyDiluted };
  });
  return { points, layers, marks: fundingRounds(data).map(r => ({ date: r.date, label: r.name })), asOf: ui.asOf, today: today() };
}

function dashboard() {
  const st = deriveState(data, ui.asOf); const ct = capTable(data, st);
  const raised = st.certs.filter(c => data.classes.find(x => x.id === c.classId).kind === 'preferred').reduce((a, c) => a + c.shares * c.price, 0)
    + st.safes.reduce((a, s) => a + s.amount, 0);
  const lastPref = [...data.classes].filter(c => c.kind === 'preferred').sort((a, b) => (b.seniority || 0) - (a.seniority || 0))[0];
  const kinds = classKinds();
  const ns = nextSteps(data, st, { twoStepOn: twoStepStatus(user.email).enabled });
  const card = (t) => `<li><b>${esc(t.title)}</b><span class="muted">${esc(t.text)}</span><a href="#/${t.link}">${esc(t.action)} →</a></li>`;
  const sp = data.setupStarted && !data.setupDone ? setupProgress(data) : null;
  const hidden = new Set(data.dashboard?.hidden || []);
  const tab = query().get('tab') === 'awards' ? 'awards' : 'ownership';
  const ov = capOverview(data, st);
  const w = {};
  w.tasks = `<div class="grid2">
    <section class="card"><h2>Your tasks</h2>${ns.tasks.length ? `<ul class="steps">${ns.tasks.map(card).join('')}</ul>` : '<p class="muted">Nothing needs doing right now. The ledger is in order.</p>'}
      <h2>Snapshot</h2><p><a href="#/captable">Fully diluted shares: <b class="fig">${num(ns.snapshot.fullyDiluted)}</b></a> · <a href="#/stakeholders">Stakeholders: <b class="fig">${ns.snapshot.stakeholders}</b></a></p></section>
    <section class="card"><h2>Recommendations</h2>${ns.recommendations.length ? `<ul class="steps">${ns.recommendations.map(card).join('')}</ul>` : '<p class="muted">No suggestions at the moment.</p>'}</section></div>`;
  w.quick = `<section class="card"><h2>Quick actions</h2><div class="row quick">${QUICK_ACTIONS.map(([l, h]) => `<a href="#/${h}">${l}</a>`).join('')}<button type="button" class="link" data-ui="palette">More in the palette (${MOD} K)</button></div></section>`;
  w.overview = `<section class="card"><div class="row between"><h2>Ownership overview</h2><a href="#/captable">View ownership table →</a></div>
    <div class="kpis tight">${kpi('Investors', num(ov.investors))}${kpi('Fully diluted shares', num(ov.fullyDiluted))}${kpi('Total cash raised', money(ov.cash))}${kpi('Value at last round price', ov.lastRound ? `${money(ov.byPrice)} <small class="muted">${price(ov.lastPrice)} × fully diluted</small>` : '—')}${kpi('Last post-money', ov.byValuation ? money(ov.byValuation) : '—')}</div>
    <div class="kpis tight">${kpi('Shares outstanding', num(ct.outstanding))}${kpi('Options outstanding', num(ct.optionsOut))}${kpi('Pool available', num(ct.poolAvailable))}${kpi('Capital raised (preferred + SAFEs)', money(raised))}${kpi('Last preferred price', lastPref ? price(lastPref.issuePrice) : '—')}</div></section>`;
  const co = classOwnership(data, st);
  w.classes = `<section class="card"><h2>Ownership by share class</h2>${co.length ? `<table><thead><tr><th>Class</th><th class="scale">Scale</th><th class="r">Shares</th><th class="r">% outstanding</th><th class="r">% fully diluted</th></tr></thead><tbody>${(() => { let at = 0; return co.map(r => { const k = r.id === 'options' ? 'opt' : r.id === 'pool' ? 'pool' : kinds[r.id] || 'common'; const bar = positionBar(at, r.pctFD, k); at += r.pctFD; return `<tr><td>${esc(r.name)}</td><td class="scale">${bar}</td><td class="r">${num(r.shares)}</td><td class="r">${r.pctOutstanding ? pct(r.pctOutstanding) : '—'}</td><td class="r">${pct(r.pctFD)}</td></tr>`; }).join(''); })()}</tbody></table>` : '<p class="muted">No shares issued yet.</p>'}</section>`;
  const ti = topInvestors(data, st, 5);
  w.investors = `<section class="card"><h2>Top investors</h2>${ti.length ? `<table><thead><tr><th>Investor</th><th class="r">Paid in</th><th class="r">Fully diluted</th><th class="r">%</th></tr></thead><tbody>${ti.map(r => `<tr><td><a href="#/stakeholder/${r.holderId}">${holderName(r.holderId)}</a></td><td class="r">${money(r.cash)}</td><td class="r">${num(r.fd)}</td><td class="r"><span class="share"><i style="--w:${(r.pctFD * 100).toFixed(2)}%"></i>${pct(r.pctFD)}</span></td></tr>`).join('')}</tbody></table>` : '<p class="muted">Nobody has paid in yet. The first cheque puts a name here.</p>'}<p class="muted">Ranked by money paid for shares plus outstanding SAFEs and notes.</p></section>`;
  const jn = journey(data).filter(p => p.date <= ui.asOf);
  w.journey = `<section class="card"><div class="row between"><h2>Journey so far</h2>${jn.length > 1 ? '<button class="btn small" data-act="journey-svg">Download chart</button>' : ''}</div>${jn.length > 1 ? journeyChart(jn) : '<p class="muted">The chart fills in as financings are recorded: it needs at least two.</p>'}</section>`;
  const fr = fundingRounds(data).filter(r => r.date <= ui.asOf);
  w.rounds = `<section class="card scroll"><div class="row between"><h2>Funding rounds</h2><span class="row"><a href="#/rounds">Details →</a>${fr.length ? '<button class="btn small" data-act="rounds-csv">Download (CSV)</button>' : ''}</span></div>${fr.length ? roundsTable(fr) : '<p class="muted">No financings recorded yet.</p>'}</section>`;
  const segsG = ownershipSegments(ct);
  w.donut = ct.fullyDiluted ? `<section class="hero">${gauge({ segments: segsG, total: ct.fullyDiluted, idle: { pct: num(ct.fullyDiluted), name: 'Fully diluted shares', val: `${data.company?.name ? data.company.name + ' · ' : ''}as of ${ui.asOf}`, detail: `${ct.rows.filter(r => r.fd > 0).length} holders on the scale · ${pct(ct.poolAvailable / ct.fullyDiluted, 1)} of it still unissued` } })}
    <div class="gauge-foot">${vizKey()}<a href="#/captable">Open the ownership table →</a></div></section>`
    : `<section class="hero">${emptyState('The scale is empty', 'Nothing has been issued as of this date. Issue founder shares or record a SAFE and the first layer appears here.', '<a class="btn primary" href="#/certificates">Issue shares</a><a class="btn" href="#/safes">Record a SAFE</a>')}</section>`;
  const sd = hidden.has('strata') ? null : strataData();
  w.strata = `<section class="card"><div class="row between"><h2>How the table was laid down</h2>${ui.asOf !== today() ? `<button type="button" class="btn small" data-asof-set="${today()}">Back to today</button>` : ''}</div>${sd ? strata(sd) : '<p class="muted">Each dated change adds a layer. The picture starts once the ledger has two days in it.</p>'}</section>`;
  w.activity = `<section class="card"><h2>Recent activity</h2>${ledgerTable([...data.ledger].sort((a, b) => b.date.localeCompare(a.date)).slice(0, 6))}<a href="#/ledger">View full ledger →</a></section>`;
  const show = (k) => hidden.has(k) ? '' : w[k];
  const pair = (a, b) => { const x = show(a), y = show(b); return x && y ? `<div class="grid2">${x}${y}</div>` : x + y; };
  const aw = awardsSummary(data, st); const sum = (f) => aw.reduce((a, p) => a + p[f], 0);
  const awards = `<div class="kpis">${kpi('Reserved for plans', num(sum('reserved')))}${kpi('Granted', num(sum('granted')))}${kpi('Outstanding', num(sum('outstanding')))}${kpi('Vested, not exercised', num(sum('vested')))}${kpi('Exercised', num(sum('exercised')))}${kpi('Available to grant', num(sum('available')))}</div>
    <section class="card scroll"><h2>Equity plans</h2><table><thead><tr><th>Plan</th><th class="r">Reserved</th><th class="r">Granted</th><th class="r">Exercised</th><th class="r">Cancelled</th><th class="r">Outstanding</th><th class="r">Vested unexercised</th><th class="r">Available</th><th class="r">Holders</th></tr></thead><tbody>
    ${aw.map(p => `<tr><td>${esc(p.name)}</td><td class="r">${num(p.reserved)}</td><td class="r">${num(p.granted)}</td><td class="r">${num(p.exercised)}</td><td class="r">${num(p.cancelled)}</td><td class="r">${num(p.outstanding)}</td><td class="r">${num(p.vested)}</td><td class="r">${num(p.available)}</td><td class="r">${p.holders}</td></tr>`).join('')}</tbody></table>
    <p><a href="#/grants">Option grants →</a> · <a href="#/employees">Team equity →</a> · <a href="#/issue">Grant options →</a></p></section>`;
  return `<div class="head"><h1>Overview</h1><button type="button" class="btn small ghost" data-act="dash-custom" aria-haspopup="dialog">Customize</button></div>${sp ? `<section class="card health warn"><b>Finish setting up your company</b> <span class="muted">${sp.complete} of ${sp.of} required steps done.</span> <a href="#/setup/${(SETUP_STEPS.find(([k]) => !sp.done[k]) || ['review'])[0]}">Continue setup →</a></section>` : ''}
  ${show('donut')}${show('tasks')}${show('quick')}
  <nav class="tabs" aria-label="Overview"><a href="#/dashboard" class="${tab === 'ownership' ? 'on' : ''}">Ownership</a><a href="#/dashboard?tab=awards" class="${tab === 'awards' ? 'on' : ''}">Equity awards</a></nav>
  ${tab === 'awards' ? awards : `${show('overview')}${show('strata')}${pair('classes', 'investors')}${show('journey')}${show('rounds')}${show('activity')}`}`;
}
const DASH_WIDGETS = [['tasks', 'Tasks and recommendations'], ['quick', 'Quick actions'], ['overview', 'Ownership overview'], ['classes', 'Ownership by share class'], ['investors', 'Top investors'], ['journey', 'Journey so far'], ['rounds', 'Funding rounds'], ['donut', 'Ownership scale'], ['strata', 'Ownership over time'], ['activity', 'Recent activity']];
const QUICK_ACTIONS = [['Add stakeholder', 'stakeholders'], ['Issue shares or options', 'issue'], ['Record a SAFE', 'safes'], ['Model a raise', 'raise'], ['Send investor update', 'updates'], ['Open deal room', 'dataroom'], ['Add a reminder', 'deadlines'], ['Create an agreement', 'templates']];
const ROUND_KIND = { common: 'Founding stock', priced: 'Priced round', safe: 'SAFE', note: 'Convertible note' };
function roundsTable(fr) {
  return `<table><thead><tr><th>Round</th><th>Type</th><th>Date</th><th class="r">Price / share</th><th class="r">Cash raised</th><th class="r">Post-money</th><th class="r">Fully diluted after</th></tr></thead><tbody>
  ${fr.map(r => `<tr><td>${esc(r.name)}</td><td>${ROUND_KIND[r.kind]}</td><td>${r.date}</td><td class="r">${r.price ? price(r.price) : '—'}${r.kind === 'safe' || r.kind === 'note' ? (r.price ? ' <small class="muted">cap</small>' : '') : ''}</td><td class="r">${money(r.cash)}</td><td class="r">${r.post ? money(r.post) : '—'}${(r.kind === 'safe' || r.kind === 'note') && r.post ? ' <small class="muted">cap</small>' : ''}</td><td class="r">${num(r.fd)}</td></tr>`).join('')}</tbody></table>`;
}
// Journey chart: bars for post-money after each financing, a line for total money raised.
function journeyChart(pts) {
  const W = 1180, H = 210, P = 36, n = pts.length, bw = 12;
  const maxV = Math.max(1, ...pts.map(p => Math.max(p.post, p.raised)));
  const x = (i) => P + (i + 0.5) * (W - 2 * P) / n, y = (v) => H - P - (v / maxV) * (H - 2 * P);
  const short = (v) => v >= 1e9 ? '$' + (v / 1e9).toFixed(1) + 'B' : v >= 1e6 ? '$' + (v / 1e6).toFixed(1) + 'M' : v >= 1e3 ? '$' + (v / 1e3).toFixed(0) + 'K' : '$' + Math.round(v);
  return `<svg class="journey" viewBox="0 0 ${W} ${H + 18}" role="img" aria-label="Post-money valuation and money raised after each financing" xmlns="http://www.w3.org/2000/svg" font-family="system-ui,sans-serif" font-size="11">
  <line x1="${P}" y1="${H - P}" x2="${W - P}" y2="${H - P}" style="stroke:var(--vz-grid)"/>
  ${pts.map((p, i) => `<rect class="bar" x="${x(i) - bw / 2}" y="${y(p.post)}" width="${bw}" height="${H - P - y(p.post)}" rx="1" style="fill:var(--vz-pref-1)"><title>${esc(p.label)} ${p.date}: post-money ${short(p.post)}</title></rect>
    <text x="${x(i)}" y="${y(p.post) - 5}" text-anchor="middle" font-weight="600" style="fill:var(--text)">${p.post ? short(p.post) : ''}</text>
    <text x="${x(i)}" y="${H - P + 14}" text-anchor="middle" style="fill:var(--text)">${esc(p.label.slice(0, 16))}</text><text x="${x(i)}" y="${H - P + 27}" text-anchor="middle" style="fill:var(--muted)">${p.date}</text>`).join('')}
  <polyline fill="none" stroke-width="1.25" stroke-linejoin="round" stroke-dasharray="1 4" stroke-linecap="round" style="stroke:var(--text)" points="${pts.map((p, i) => `${x(i)},${y(p.raised)}`).join(' ')}"/>
  ${pts.map((p, i) => `<rect x="${x(i) - 4}" y="${y(p.raised) - 4}" width="8" height="8" stroke-width="2" style="fill:var(--text);stroke:var(--bg)"><title>${esc(p.label)} ${p.date}: raised to date ${short(p.raised)}</title></rect>`).join('')}
  <rect x="${P}" y="4" width="10" height="10" rx="1" style="fill:var(--vz-pref-1)"/><text x="${P + 14}" y="13" style="fill:var(--text)">Post-money</text><rect x="${P + 100}" y="8" width="14" height="3" style="fill:var(--text)"/><text x="${P + 118}" y="13" style="fill:var(--text)">Raised to date</text></svg>`;
}
// A downloaded chart has no stylesheet, so its colours are written out (light theme, for a white page).
const CHART_PRINT = { '--vz-pref-1': '#1b66e0', '--vz-grid': '#d3d7dc', '--text': '#0b0c0e', '--muted': '#5a616b', '--bg': '#ffffff' };

// Raise funds: one place to plan and run a raise. Projected dilution, how this company's
// SAFE terms compare with figures the person enters, and the tools that go with a raise.
const raiseUi = { raise: 1000000, preMoney: 9000000, poolTopUpPct: 0, dilutionPct: '' };
function raiseView() {
  const st = deriveState(data, ui.asOf); const ct = capTable(data, st);
  const d = projectedDilution(raiseUi);
  const bm = data.benchmarks || {};
  const mx = safeTermsMix(data, { benchmarks: bm });
  const MIX = [['cap', 'Valuation cap, no discount'], ['cap-discount', 'Valuation cap and discount'], ['discount', 'Discount, no valuation cap'], ['neither', 'Neither']];
  const mixColors = ['var(--vz-pref-1)', 'var(--vz-common)', 'var(--vz-pref-3)', 'var(--vz-pool)'];
  return `<div class="head"><h1>Raise funds</h1>${asOfBar()}</div>
  <section class="card"><h2>Raise with SAFEs, start to finish</h2><ol class="steps">
    <li><b>Model it</b><span class="muted">See what investors would own and what you keep at different caps and discounts.</span><a href="#/safemodel">Model SAFEs →</a></li>
    <li><b>Run the fundraise</b><span class="muted">Set a target and standard terms, create a SAFE per investor and track it from sent to signed to funded.</span><a href="#/fundraise">SAFE fundraise →</a></li>
    <li><b>Share the paperwork</b><span class="muted">Put the documents investors ask for in one place.</span><a href="#/dataroom">Deal room →</a></li>
    <li><b>Keep investors posted</b><span class="muted">Write a short update with your key numbers filled in from the records.</span><a href="#/updates">Investor updates →</a></li>
    <li><b>Price the round</b><span class="muted">When you raise a priced round, the SAFEs convert and the pool is topped up.</span><a href="#/round">Model a priced round →</a></li></ol></section>
  <div class="grid2">
  <section class="card"><h2>Ownership dilution</h2>
    <p class="muted">Every holder's stake shrinks by the same share in the next round. For example, if you own 50% and the round dilutes by 20%, you end up with 40%. Enter the round you have in mind, or type a dilution directly.</p>
    <form class="grid-form" data-form="raise-in"><label>Amount to raise<input name="raise" type="number" min="0" value="${raiseUi.raise}"></label><label>Pre-money valuation<input name="preMoney" type="number" min="0" value="${raiseUi.preMoney}"></label>
      <label>Pool top-up before the round %<input name="poolTopUpPct" type="number" min="0" max="50" step="0.1" value="${raiseUi.poolTopUpPct}"></label><label>Or dilution %<input name="dilutionPct" type="number" min="0" max="99" step="0.1" value="${raiseUi.dilutionPct}" placeholder="worked out"></label></form>
    <div class="kpis tight">${kpi('Projected dilution', pct(d))}${kpi('Post-money', money(+raiseUi.preMoney + +raiseUi.raise))}</div>
    ${ct.rows.length ? `<table><thead><tr><th>Stakeholder</th><th class="r">Now</th><th class="r">After the round</th></tr></thead><tbody>${ct.rows.slice(0, 8).map(r => `<tr><td>${holderName(r.holderId)}</td><td class="r">${pct(r.pctFD)}</td><td class="r">${pct(r.pctFD * (1 - d))}</td></tr>`).join('')}</tbody></table>` : ''}
    <p><a href="#/safemodel">Model your raise in detail →</a></p></section>
  <section class="card"><h2>Your SAFE terms</h2>
    ${mx.count ? `<div class="kpis tight">${kpi('SAFEs', mx.count)}${kpi('Raised on SAFEs', money(mx.total))}${kpi('Median cap', mx.medianCap ? money(mx.medianCap) : '—')}${kpi('Investors', `${mx.investors} <small class="muted">(${mx.band})</small>`)}</div>
    <div class="stack-bar big">${MIX.map(([k], i) => `<i style="width:${(mx.share[k] * 100).toFixed(2)}%;background:${mixColors[i]}"></i>`).join('')}</div>
    <ul class="legend inline">${MIX.map(([k, l], i) => `<li><i style="background:${mixColors[i]}"></i>${l} <b>${pct(mx.share[k], 0)}</b></li>`).join('')}</ul>` : '<p class="muted">No SAFEs recorded yet. Record one on <a href="#/safes">SAFEs &amp; notes</a> to compare its terms.</p>'}
    <h2>Compare caps with market figures</h2><p class="muted">Enter valuation-cap percentiles from a market report you trust for your industry and stage. They're saved with your company and used only for this comparison.</p>
    <form class="grid-form" data-form="bench"><label>Source<input name="source" value="${esc(bm.source || '')}" placeholder="Report and date"></label><label>25th percentile cap<input name="p25" type="number" min="0" value="${bm.p25 || ''}"></label><label>Median cap<input name="p50" type="number" min="0" value="${bm.p50 || ''}"></label><label>75th percentile cap<input name="p75" type="number" min="0" value="${bm.p75 || ''}"></label><button class="btn small">Save figures</button></form>
    ${mx.count && bm.p50 ? `<table><thead><tr><th>SAFE</th><th>Investor</th><th class="r">Cap</th><th class="r">Discount</th><th>Against the market</th></tr></thead><tbody>${mx.rows.map(r => `<tr><td>${esc(r.label)}</td><td>${holderName(r.holderId)}</td><td class="r">${r.cap ? money(r.cap) : 'None'}</td><td class="r">${r.discount ? pct(r.discount, 0) : '—'}</td><td>${r.position || 'no cap'}</td></tr>`).join('')}</tbody></table>` : ''}
  </section></div>
  <section class="card scroll"><div class="row between"><h2>Funding history</h2><a href="#/rounds">All details →</a></div>${(() => { const fr = fundingRounds(data); return fr.length ? roundsTable(fr) : '<p class="muted">No financings yet.</p>'; })()}</section>`;
}

// Consents: board and shareholder written consents. Set up who takes part and reusable
// resolution templates, draft a consent, circulate it, record each response, and see when
// it has the approvals it needs.
const CONSENT_TEMPLATES = {
  board: [
    ['Approve option grants', 'the stock option grants listed in the attached schedule are approved, at an exercise price equal to the fair market value of the common stock on the grant date.'],
    ['Adopt a 409A valuation', 'the independent valuation of the common stock dated as shown is adopted as its fair market value for option grants until it is replaced.'],
    ['Appoint an officer', 'the person named is appointed to the office stated, to serve at the pleasure of the board.'],
    ['Open a bank account', 'the officers are authorized to open and operate accounts in the company\'s name with the bank named and to sign its standard resolutions.'],
    ['Approve the annual budget', 'the operating budget for the coming fiscal year, as presented to the board, is approved.'],
  ],
  shareholder: [
    ['Increase the option pool', 'the number of shares reserved under the equity incentive plan is increased by the number stated.'],
    ['Increase authorized shares', 'an amendment to the certificate of incorporation increasing the authorized shares to the number stated is approved.'],
    ['Elect directors', 'the persons named are elected as directors to serve until their successors are elected and qualified.'],
    ['Approve a financing', 'the sale of preferred stock on the terms presented, and the related amendments to the certificate of incorporation, are approved.'],
  ],
};
function consentSetup(body) {
  const s = data.consentSetup || (data.consentSetup = {});
  if (!s[body]) s[body] = { participants: body === 'board' ? data.stakeholders.filter(x => /board|director/i.test((x.relationship || '') + ' ' + (x.title || ''))).map(x => x.id) : [], templates: CONSENT_TEMPLATES[body].map(([title, text]) => ({ id: uid('ctpl'), title, text })) };
  return s[body];
}
const CONSENT_STATUS = { draft: 'Draft', circulating: 'Out for approval', passed: 'Approved', failed: 'Not approved', withdrawn: 'Withdrawn' };
const ruleLabel = (r) => r === 'unanimous' ? 'Unanimous' : r === 'majority' ? 'Majority' : `At least ${r}%`;
function consentsView() {
  const body = query().get('body') === 'shareholder' ? 'shareholder' : 'board';
  const st = deriveState(data, today()); const setupB = consentSetup(body);
  const list = (data.consents || []).filter(c => c.body === body).sort((a, b) => (b.created || '').localeCompare(a.created || ''));
  const rows = list.map(c => ({ c, t: consentTally(data, st, c) }));
  const count = (s) => rows.filter(r => r.t.status === s).length;
  const approvedSets = drafts().filter(s => s.status !== 'draft');
  const label = body === 'board' ? 'Board' : 'Shareholder';
  return `<div class="head"><h1>Consents</h1></div>
  <nav class="tabs" aria-label="Consent type"><a href="#/consents" class="${body === 'board' ? 'on' : ''}">Board</a><a href="#/consents?body=shareholder" class="${body === 'shareholder' ? 'on' : ''}">Shareholder</a></nav>
  <p class="muted">${body === 'board' ? 'Directors approve actions in writing instead of meeting. Each director has one vote; written board consents normally need every director.' : 'Stockholders approve actions in writing. Votes are the shares each holder has today (preferred counted as converted); holders of a majority of the votes outstanding can usually act without a meeting.'}</p>
  <div class="kpis">${kpi('Drafts', count('draft'))}${kpi('Out for approval', count('circulating'))}${kpi('Approved', count('passed'))}${kpi('Not approved', count('failed'))}</div>
  <details class="card" ${body === 'board' && !setupB.participants.length ? 'open' : ''}><summary><b>Manage ${label.toLowerCase()} consents</b> <span class="muted">${body === 'board' ? `${setupB.participants.length} director${setupB.participants.length === 1 ? '' : 's'}, ` : ''}${setupB.templates.length} templates</span></summary>
    ${body === 'board' ? `<h2>Directors</h2><form class="stack" data-form="cs-dirs" data-body="board"><fieldset>${data.stakeholders.map(s => `<label class="check"><input type="checkbox" name="ids" value="${s.id}" ${setupB.participants.includes(s.id) ? 'checked' : ''}> ${esc(s.name)}</label>`).join('') || '<span class="muted">Add stakeholders first.</span>'}</fieldset><button class="btn small">Save directors</button></form>` : '<p class="muted">Every holder of voting shares takes part, weighted by shares. Mark a class as non-voting on Share classes &amp; plans to leave it out.</p>'}
    <h2>Templates</h2><ul class="issues">${setupB.templates.map(t => `<li><b>${esc(t.title)}</b> <span class="muted">${esc(t.text)}</span> <button class="btn ghost small" data-act="cs-tpldel" data-body="${body}" data-id="${t.id}">Remove</button></li>`).join('')}</ul>
    <form class="grid-form" data-form="cs-tpladd" data-body="${body}"><label>Title<input name="title" required></label><label>Resolution text<input name="text" required placeholder="the … is approved."></label><button class="btn small">Add template</button></form></details>
  <section class="card"><h2>New ${label.toLowerCase()} consent</h2><form class="stack" data-form="cs-new" data-body="${body}">
    <div class="grid-form"><label>Title<input name="title" required placeholder="e.g. Q3 option grants"></label>
    <label>Start from a template<select data-cs-tpl data-body="${body}"><option value="">Choose…</option>${setupB.templates.map(t => `<option value="${t.id}">${esc(t.title)}</option>`).join('')}</select></label>
    ${approvedSets.length && body === 'board' ? `<label>Or from an equity draft set<select data-cs-set><option value="">Choose…</option>${approvedSets.map(s => `<option value="${s.id}">${esc(s.name)}</option>`).join('')}</select></label>` : ''}
    <label>Approval needed<select name="threshold"><option value="${body === 'board' ? 'unanimous' : 'majority'}">${body === 'board' ? 'Unanimous' : 'Majority of votes outstanding'}</option><option value="${body === 'board' ? 'majority' : 'unanimous'}">${body === 'board' ? 'Majority of directors' : 'Unanimous'}</option><option value="66.67">At least two thirds</option><option value="75">At least 75%</option></select></label></div>
    <label>Resolutions <span class="muted">(one per paragraph; each starts "RESOLVED,")</span><textarea name="resolutions" rows="5" required></textarea></label>
    <button class="btn primary">Create draft</button></form></section>
  <section class="card scroll"><h2>${label} consents</h2>${rows.length ? `<table><thead><tr><th>Title</th><th>Created</th><th>Rule</th><th>Status</th>${body === 'board' ? '<th>Signature</th>' : ''}<th class="r">Approved</th><th></th></tr></thead><tbody>${rows.map(({ c, t }) => `<tr><td><a href="#/consent/${c.id}">${esc(c.title)}</a></td><td>${(c.created || '').slice(0, 10)}</td><td>${ruleLabel(t.rule)}</td><td><span class="tag ${t.status}">${CONSENT_STATUS[t.status]}</span></td>${body === 'board' ? `<td>${sigCell('consent', c.id, 'consent')}</td>` : ''}<td class="r">${body === 'board' ? `${t.yes} of ${t.total}` : pct(t.total ? t.yes / t.total : 0)}</td><td><a href="#/consent/${c.id}">Open</a></td></tr>`).join('')}</tbody></table>` : emptyState('Nothing awaiting a signature', 'A consent records a decision without a meeting. Start one from a template and it collects approvals here.')}</section>`;
}
// Board consents can be signed by the directors through SignuDoc. The consent is effective when the envelope completes;
// the approval count above is still the ledger's own tally from the responses recorded here (nothing in the ledger changes).
function consentSignature(c) {
  const env = sigFor('consent', c.id, 'consent'), eff = consentEffective(forDocRef(sigEnvs(), docRef('consent', 'consent', c.id)));
  const canSend = sigWriter() && c.circulated && !c.withdrawn && (!env || !['sent', 'draft'].includes(env.status));
  const menu = menuFor(env);
  return `<section class="card"><div class="head"><h2>Director signatures</h2>${pillOf(env)}${eff.effective ? ` <span class="tag ok">Effective ${esc(new Date(eff.on).toLocaleDateString('en-US', { dateStyle: 'medium' }))}</span>` : ''}</div>
    <p class="muted">${eff.effective ? 'Every director has signed, so this consent is effective.' : env && ['sent', 'draft'].includes(env.status) ? 'Waiting for the directors to sign. The consent is effective when the last one signs.' : c.circulated ? 'Send the consent to the directors to sign electronically. It is effective when the last director signs.' : 'Send the consent for approval first, then send it for signature.'}</p>
    <div class="row">${canSend ? signSendBtn('consent', 'consent', c.id) : ''}${menu ? rowMenu(c.title, menu) : ''}</div></section>`;
}
function consentView(id) {
  const c = (data.consents || []).find(x => x.id === id); if (!c) return '<p>Consent not found. <a href="#/consents">All consents</a></p>';
  const t = consentTally(data, deriveState(data, today()), c);
  const board = c.body === 'board';
  return `<div class="head"><h1>${esc(c.title)}</h1><span class="tag ${t.status}">${CONSENT_STATUS[t.status]}</span></div>
  <p class="muted"><a href="#/consents${board ? '' : '?body=shareholder'}">‹ ${board ? 'Board' : 'Shareholder'} consents</a> · ${ruleLabel(t.rule)} approval</p>
  <div class="kpis">${kpi('For', board ? t.yes : num(t.yes))}${kpi('Against', board ? t.no : num(t.no))}${kpi('Not yet responded', board ? t.out : num(t.out))}${kpi('Needed to approve', board ? t.needed : num(t.needed))}</div>
  ${t.total ? `<div class="stack-bar big"><i style="width:${(t.yes / t.total * 100).toFixed(2)}%;background:var(--vz-good)" title="For"></i><i style="width:${(t.no / t.total * 100).toFixed(2)}%;background:var(--vz-bad)" title="Against"></i></div>` : `<p class="error">${board ? 'No directors are set for this consent.' : 'Nobody holds voting shares yet.'}</p>`}
  ${board ? consentSignature(c) : ''}
  <section class="card"><h2>Resolutions</h2>${(c.resolutions || []).map(r => `<p><b>RESOLVED,</b> ${esc(r)}</p>`).join('')}
    <div class="row">${!c.circulated && !c.withdrawn ? `<button class="btn primary" data-act="cs-circ" data-id="${c.id}">Send for approval</button>` : ''}<button class="btn" data-act="cs-print" data-id="${c.id}">Open consent document</button>${c.circulated && !c.withdrawn && t.status === 'circulating' ? `<button class="btn" data-act="cs-withdraw" data-id="${c.id}">Withdraw</button>` : ''}${!c.circulated || c.withdrawn ? `<button class="btn danger" data-act="cs-del" data-id="${c.id}">Delete</button>` : ''}</div>
    ${!c.circulated ? '<p class="muted">Responses can be recorded once the consent is sent for approval. Sending records today\'s date; share the consent document with each signer yourself.</p>' : ''}</section>
  <section class="card scroll"><h2>${board ? 'Directors' : 'Stockholders'}</h2><table><thead><tr><th>Name</th>${board ? '' : '<th class="r">Votes</th><th class="r">%</th>'}<th>Response</th><th>Date</th><th></th></tr></thead><tbody>
  ${t.voters.map(v => { const r = (c.responses || {})[v.holderId] || {}; return `<tr><td>${holderName(v.holderId)}</td>${board ? '' : `<td class="r">${num(v.weight)}</td><td class="r">${pct(v.weight / t.total)}</td>`}<td>${r.answer === 'approve' ? 'Approves' : r.answer === 'reject' ? 'Does not approve' : '<span class="muted">Waiting</span>'}</td><td>${r.date || ''}</td><td>${c.circulated && !c.withdrawn ? `<form class="row" data-form="cs-resp" data-id="${c.id}" data-holder="${v.holderId}"><input name="date" type="date" value="${r.date || today()}" aria-label="Response date"><button class="btn small" name="answer" value="approve">Approve</button><button class="btn small" name="answer" value="reject">Reject</button>${r.answer ? '<button class="btn ghost small" name="answer" value="">Clear</button>' : ''}</form>` : ''}</td></tr>`; }).join('')}</tbody></table></section>`;
}

// Equity statements: a plain statement for each person of what they hold, what has vested,
// what it costs to exercise and what it's worth, ready to print or send.
const slipUi = { exits: [25000000, 100000000, 500000000] };
function slipPeople(st) {
  const held = new Set([...st.certs.map(c => c.holderId), ...st.grants.filter(g => g.outstanding > 0).map(g => g.holderId)]);
  return data.stakeholders.filter(s => held.has(s.id));
}
function slipsView() {
  const st = deriveState(data, ui.asOf); const people = slipPeople(st);
  const id = query().get('holder') || people.find(s => st.grants.some(g => g.holderId === s.id))?.id || people[0]?.id;
  const es = id ? equityStatement(data, st, id, { exitValues: slipUi.exits }) : null;
  return `<div class="head"><h1>Equity statements</h1>${asOfBar()}</div>
  <p class="muted">A one-page statement for each person: shares and options held, what has vested, the next vesting date, the cost to exercise, and what it's worth at your latest 409A value, at the last round price and at a few sale prices. Useful for offer letters, reviews and year-end.</p>
  ${people.length ? `<section class="card"><div class="grid-form"><label>Person<select data-slip-holder>${people.map(s => `<option value="${s.id}" ${s.id === id ? 'selected' : ''}>${esc(s.name)}</option>`).join('')}</select></label></div>
    <form class="grid-form" data-form="slip-exits">${slipUi.exits.map((v, i) => `<label>Sale price ${i + 1}<input name="e${i}" type="number" min="0" step="1000000" value="${v}"></label>`).join('')}</form>
    <div class="row"><button class="btn primary" data-act="slip-open" data-id="${id}">Open statement</button><button class="btn" data-act="slip-all">Open statements for the team (${people.filter(s => TEAM_RELATIONSHIPS.includes((s.relationship || '').toLowerCase())).length})</button></div></section>
  ${es ? `<div class="kpis">${kpi('Shares held', num(es.shares))}${kpi('Options vested', num(es.options.vested))}${kpi('Options unvested', num(es.options.unvested))}${kpi('Cost to exercise vested', money(es.options.costToExercise))}${kpi('Value at 409A price', es.fmv ? money(es.value.sharesAtFmv + es.value.optionsAtFmv) : '—')}${kpi('Value at last round price', es.roundPrice ? money(es.value.sharesAtRound + es.value.optionsAtRound) : '—')}</div>
  <section class="card scroll doc-preview">${statementBody(data, es, data.stakeholders.find(s => s.id === id)?.name || '')}</section>` : ''}` : '<p class="muted">Nobody holds shares or options yet.</p>'}`;
}
function openSlips(ids) {
  const st = deriveState(data, ui.asOf);
  const items = ids.map(id => ({ name: data.stakeholders.find(s => s.id === id)?.name || '', es: equityStatement(data, st, id, { exitValues: slipUi.exits }) }));
  if (items.length) showHtml(equityStatementsDoc(data, items), items.length === 1 ? 'Equity statement ' + items[0].name : 'Equity statements');
}

// Scenarios: save named "what if" models (a sale, or a priced round), reopen them later
// recomputed from the latest ledger, and compare several side by side.
function scenariosView() {
  const list = [...(data.scenarios || [])].sort((a, b) => (b.created || '').localeCompare(a.created || ''));
  const type = query().get('type') === 'round' ? 'round' : 'waterfall';
  const cmp = (query().get('compare') || '').split(',').filter(Boolean).map(id => list.find(s => s.id === id)).filter(Boolean);
  const runs = cmp.map(s => ({ s, r: runScenario(data, s) }));
  const ids = [...new Set(runs.flatMap(x => x.r.holders.map(h => h.holderId)))];
  const summary = (s) => s.type === 'round' ? `${money(s.investment)} at ${money(s.preMoney)} pre-money, ${s.poolPct || 0}% pool` : `${money(s.exitValue)} sale${+s.debt ? `, ${money(s.debt)} debt` : ''}`;
  return `<div class="head"><h1>Scenarios</h1></div>
  <p class="muted">Save "what if" models to come back to. Each is worked out again from your latest records whenever you open it, so it stays current as you issue equity.</p>
  <section class="card"><h2>New scenario</h2>
  <nav class="tabs" aria-label="Scenario type"><a href="#/scenarios" class="${type === 'waterfall' ? 'on' : ''}">Sale of the company (exit payout)</a><a href="#/scenarios?type=round" class="${type === 'round' ? 'on' : ''}">Financing round</a></nav>
  <form class="grid-form" data-form="scn-new" data-type="${type}"><label>Scenario name<input name="name" required value="${type === 'round' ? 'Series A' : 'Exit'} - ${today()}"></label>
    ${type === 'round' ? `<label>New investment<input name="investment" type="number" min="1" value="5000000" required></label><label>Pre-money valuation<input name="preMoney" type="number" min="1" value="20000000" required></label><label>Unallocated pool after round %<input name="poolPct" type="number" min="0" max="50" step="0.1" value="10"></label><label class="check"><input type="checkbox" name="includeSafes" checked> Convert outstanding SAFEs and notes</label><label>Closing date<input name="date" type="date" value="${today()}" required></label>`
      : `<label>Exit value (sale price)<input name="exitValue" type="number" min="0" value="50000000" required></label><label>Debt repaid first (not convertible)<input name="debt" type="number" min="0" value="0"></label><label>Projected exit date<input name="date" type="date" value="${today()}" required></label>`}
    <button class="btn primary">Save and open</button></form></section>
  <section class="card scroll"><h2>Saved scenarios</h2>${list.length ? `<form data-form="scn-compare"><table><thead><tr><th></th><th>Name</th><th>Type</th><th>Assumptions</th><th>Date</th><th></th></tr></thead><tbody>${list.map(s => `<tr><td><input type="checkbox" name="ids" value="${s.id}" aria-label="Compare ${esc(s.name)}" ${cmp.includes(s) ? 'checked' : ''}></td><td><a href="#/scenario/${s.id}">${esc(s.name)}</a></td><td>${s.type === 'round' ? 'Financing round' : 'Exit payout'}</td><td>${summary(s)}</td><td>${s.date}</td><td><button type="button" class="btn ghost small" data-act="scn-del" data-id="${s.id}">Delete</button></td></tr>`).join('')}</tbody></table><button class="btn small">Compare selected</button></form>` : emptyState('No scenarios saved', 'A scenario is a what-if kept apart from the ledger: a raise, a pool top-up, an exit. Create one above.')}</section>
  ${runs.length ? `<section class="card scroll"><h2>Comparison</h2><table><thead><tr><th>Stakeholder</th>${runs.map(x => `<th class="r">${esc(x.s.name)}<br><small class="muted">${x.s.type === 'round' ? 'ownership after' : 'payout'}</small></th>`).join('')}</tr></thead><tbody>
    ${ids.map(id => `<tr><td>${holderName(id)}</td>${runs.map(x => { const h = x.r.holders.find(y => y.holderId === id); return `<td class="r">${!h ? '—' : x.r.type === 'round' ? pct(h.after) : money(h.payout)}</td>`; }).join('')}</tr>`).join('')}
    <tr><td><i>New investors / per common share</i></td>${runs.map(x => `<td class="r">${x.r.type === 'round' ? pct(x.r.newInvestorPct) : price(x.r.commonPer)}</td>`).join('')}</tr></tbody></table></section>` : ''}`;
}
function scenarioFields(type, d, f) {
  const base = { name: (d.name || '').trim() || 'Scenario', date: d.date || today() };
  return type === 'round'
    ? { ...base, investment: +d.investment || 0, preMoney: +d.preMoney || 0, poolPct: +d.poolPct || 0, includeSafes: !!f.querySelector('[name="includeSafes"]')?.checked }
    : { ...base, exitValue: +d.exitValue || 0, debt: +d.debt || 0 };
}
function scenarioView(id) {
  const s = (data.scenarios || []).find(x => x.id === id); if (!s) return '<p>Scenario not found. <a href="#/scenarios">All scenarios</a></p>';
  const r = runScenario(data, s);
  const head = `<div class="head"><h1>${esc(s.name)}</h1><span class="tag">${s.type === 'round' ? 'Financing round' : 'Exit payout'}</span></div><p class="muted"><a href="#/scenarios">‹ All scenarios</a> · worked out from records dated up to ${r.date}</p>`;
  const edit = s.type === 'round'
    ? `<label>New investment<input name="investment" type="number" min="1" value="${s.investment}"></label><label>Pre-money valuation<input name="preMoney" type="number" min="1" value="${s.preMoney}"></label><label>Pool after round %<input name="poolPct" type="number" min="0" max="50" step="0.1" value="${s.poolPct || 0}"></label><label class="check"><input type="checkbox" name="includeSafes" ${s.includeSafes !== false ? 'checked' : ''}> Convert SAFEs and notes</label><label>Closing date<input name="date" type="date" value="${s.date}"></label>`
    : `<label>Exit value<input name="exitValue" type="number" min="0" value="${s.exitValue}"></label><label>Debt repaid first<input name="debt" type="number" min="0" value="${s.debt || 0}"></label><label>Projected exit date<input name="date" type="date" value="${s.date}"></label>`;
  const form = `<section class="card"><form class="grid-form" data-form="scn-edit" data-id="${s.id}"><label>Name<input name="name" value="${esc(s.name)}"></label>${edit}</form></section>`;
  if (r.type === 'round') {
    const R = r.round;
    return head + form + `<div class="kpis">${kpi('Price per share', price(R.price))}${kpi('Post-money valuation', money(R.postMoney))}${kpi('New investor shares', num(R.newShares))}${kpi('New investors own', pct(r.newInvestorPct))}${kpi('Pool top-up', num(R.poolAdd))}${kpi('Pool after round', pct(r.poolPct))}</div>
    <section class="card scroll"><h2>Ownership before and after</h2><table><thead><tr><th>Stakeholder</th><th class="r">Before</th><th class="r">After</th><th class="r">Change</th><th class="r">Value at round price</th></tr></thead><tbody>${r.holders.map(h => `<tr><td>${holderName(h.holderId)}</td><td class="r">${pct(h.before)}</td><td class="r">${pct(h.after)}</td><td class="r">${pct(h.after - h.before)}</td><td class="r">${money(h.value)}</td></tr>`).join('')}</tbody></table>
    <p><a href="#/round">Open the round modeller to record this round →</a></p></section>`;
  }
  return head + form + `<div class="kpis">${kpi('Exit value', money(r.exitValue))}${kpi('Debt repaid first', money(r.debt))}${kpi('Left for shareholders', money(r.net))}${kpi('Value per common share', price(r.commonPer))}${r.classPay.map(c => kpi(esc(c.cls.name), money(c.amount) + (c.converted ? ' (converts)' : ' (takes preference)'))).join('')}</div>
  <section class="card scroll"><h2>Payout by stakeholder</h2><table><thead><tr><th>Stakeholder</th><th class="r">Payout</th><th class="r">Share of proceeds</th></tr></thead><tbody>${r.holders.map(h => `<tr><td>${holderName(h.holderId)}</td><td class="r">${money(h.payout)}</td><td class="r">${pct(h.share)}</td></tr>`).join('')}</tbody></table>
  <p class="muted">Debt is paid first, then preferences by seniority, then the rest shared as converted. In-the-money options are assumed exercised. Outstanding SAFEs take the greater of their purchase amount or their as-converted share; notes are repaid with interest before any stock.</p></section>`;
}

// Reports: a library of ready-made reports by category. Customise picks the date, period and
// columns and previews the result; Generate downloads it as a spreadsheet (CSV). Customised
// setups can be saved as your own reports.
const rpUi = {};
const PCT_KEYS = new Set(['pctOutstanding', 'pctFD', 'used', 'discount', 'rate']);
const PRICE_KEYS = new Set(['strike', 'price', 'value', 'fmv']);
const MONEY_KEYS = new Set(['amount', 'cash', 'paid', 'spread', 'cap', 'costToExercise']);
function fmtCell(k, v) {
  if (v === '' || v == null) return '';
  if (typeof v !== 'number') return esc(v);
  if (PCT_KEYS.has(k)) return pct(v);
  if (PRICE_KEYS.has(k)) return price(v);
  if (MONEY_KEYS.has(k)) return money(v);
  return num(v);
}
function reportOpts(id) { return rpUi[id] || (rpUi[id] = { asOf: ui.asOf, from: '', to: '', months: 12, columns: [] }); }
function reportsView() {
  const custom = query().get('tab') === 'custom'; const q = (query().get('search') || '').toLowerCase();
  const allMine = data.customReports || [], mine = allMine.filter(c => !isBuilderDef(c)), built = allMine.filter(isBuilderDef);
  const match = (t) => !q || t.toLowerCase().includes(q);
  const card = (rp, c) => `<li><b>${esc(c ? c.name : rp.name)}</b><span class="muted">${esc(c ? `Based on ${rp.name}` : rp.blurb)}</span><span class="row"><a class="btn small" href="#/report/${rp.id}${c ? '?custom=' + c.id : ''}">Customise</a><button class="btn small primary" data-act="rp-gen" data-id="${rp.id}" data-custom="${c ? c.id : ''}">Generate</button>${c ? `<button class="btn ghost small" data-act="rp-del" data-id="${c.id}">Remove</button>` : ''}</span></li>`;
  return `<div class="head"><h1>Reports</h1>${asOfBar()}</div>
  <p class="muted">Ready-made reports worked out from your ledger as of the date above. Generate downloads a spreadsheet; Customise lets you pick the date, period and columns, preview, print, or save the setup as your own report.</p>
  <nav class="tabs" aria-label="Report lists"><a href="#/reports" class="${custom ? '' : 'on'}">Ready-made (${REPORTS.length})</a><a href="#/reports?tab=custom" class="${custom ? 'on' : ''}">Your reports (${allMine.length})</a></nav>
  <div class="row"><a class="btn primary" href="#/report-builder">New custom report</a><button class="btn" data-act="ocf-export">Export Open Cap Table (OCF)</button><button class="btn" data-act="ocf-import">Import Open Cap Table (OCF)</button></div>
  <form class="row" data-form="rp-search"><input name="search" value="${esc(q)}" placeholder="Search reports" aria-label="Search reports"><button class="btn small">Search</button></form>
  ${custom ? `<section class="card"><ul class="steps">${built.filter(c => match(c.name)).map(c => `<li><b>${esc(c.name)}</b><span class="muted">Custom report</span><span class="row"><a class="btn small" href="#/report-builder?custom=${c.id}">Edit</a><button class="btn small primary" data-act="bld-csv-saved" data-id="${c.id}">Download (CSV)</button><button class="btn ghost small" data-act="rp-del" data-id="${c.id}">Remove</button></span></li>`).join('')}${mine.filter(c => match(c.name)).map(c => card(REPORTS.find(r => r.id === c.base), c)).join('') || (built.length ? '' : '<li class="muted">No saved reports yet. Open a report with Customise and save the setup.</li>')}</ul></section>`
    : REPORT_CATEGORIES.map(cat => { const list = REPORTS.filter(r => r.category === cat && (match(r.name) || match(r.blurb))); return list.length ? `<section class="card"><h2>${cat}</h2><ul class="steps">${list.map(r => card(r)).join('')}</ul></section>` : ''; }).join('')}`;
}
let bld = null, bldFor = null;
function builderView() {
  const cid = query().get('custom') || '';
  if (bldFor !== cid || !bld) { const saved = (data.customReports || []).find(c => c.id === cid && isBuilderDef(c)); bld = saved ? structuredClone(saved) : newDef(); bldFor = cid; }
  return `<div class="head"><h1>Report builder</h1></div><p class="muted"><a href="#/reports?tab=custom">‹ Your reports</a> · Pick a source, columns and filters; the preview updates as you go.</p>` + renderBuilder(data, bld, fmtCell);
}
function reportView(id) {
  const rp = REPORTS.find(r => r.id === id); if (!rp) return '<p>Report not found. <a href="#/reports">All reports</a></p>';
  const cid = query().get('custom'); const saved = (data.customReports || []).find(c => c.id === cid);
  if (saved && !rpUi['loaded:' + cid]) { rpUi[id] = { ...reportOpts(id), ...saved.opts }; rpUi['loaded:' + cid] = true; }
  const o = reportOpts(id);
  const r = runReport(data, rp, o);
  const chosen = new Set(r.columns.map(c => c[0]));
  return `<div class="head"><h1>${esc(saved ? saved.name : rp.name)}</h1><span class="tag">${rp.category}</span></div>
  <p class="muted"><a href="#/reports">‹ All reports</a> · ${esc(rp.blurb)}</p>
  <section class="card"><form class="grid-form" data-form="rp-opts" data-id="${id}">
    <label>As of<input name="asOf" type="date" value="${o.asOf}"></label>
    ${rp.period ? `<label>From<input name="from" type="date" value="${o.from}"></label><label>To<input name="to" type="date" value="${o.to}"></label>` : ''}
    ${rp.months ? `<label>Months ahead<input name="months" type="number" min="1" max="36" value="${o.months}"></label>` : ''}</form>
    <details class="pop"><summary class="btn small">Columns (${r.columns.length} of ${r.allColumns.length})</summary><div class="pop-body">${r.allColumns.map(([k, l]) => `<label class="check"><input type="checkbox" data-rpcol="${esc(k)}" data-id="${id}" ${chosen.has(k) ? 'checked' : ''}> ${esc(l)}</label>`).join('')}</div></details>
    <div class="row"><button class="btn primary" data-act="rp-gen" data-id="${id}">Download (CSV)</button><button class="btn" data-act="rp-print" data-id="${id}">Print</button></div>
    <form class="row" data-form="rp-save" data-id="${id}"><input name="name" required placeholder="Name for your report" aria-label="Report name" value="${esc(saved ? saved.name : '')}"><button class="btn small">${saved ? 'Save as new' : 'Save as my report'}</button></form></section>
  <section class="card scroll"><h2>${num(r.rows.length)} row${r.rows.length === 1 ? '' : 's'}${r.rows.length > 200 ? ' (first 200 shown)' : ''}</h2>${r.rows.length ? `<table><thead><tr>${r.columns.map(([k, l]) => `<th class="${typeof r.rows[0][k] === 'number' ? 'r' : ''}">${esc(l)}</th>`).join('')}</tr></thead><tbody>${r.rows.slice(0, 200).map(row => `<tr>${r.columns.map(([k]) => `<td class="${typeof row[k] === 'number' ? 'r' : ''}">${fmtCell(k, row[k])}</td>`).join('')}</tr>`).join('')}</tbody></table>` : '<p class="muted">Nothing to report for these settings.</p>'}</section>`;
}
function generateReport(id, customId) {
  const rp = REPORTS.find(r => r.id === id); if (!rp) return;
  const c = (data.customReports || []).find(x => x.id === customId);
  const r = runReport(data, rp, c ? { asOf: ui.asOf, ...c.opts } : reportOpts(id));
  downloadRows(`${(c ? c.name : rp.name).replace(/[^\w-]+/g, '-').toLowerCase()}-${r.options.asOf}.csv`, r.columns.map(x => x[1]), r.rows.map(row => r.columns.map(([k]) => row[k] ?? '')));
}
function printReport(id) {
  const rp = REPORTS.find(r => r.id === id); const r = runReport(data, rp, reportOpts(id));
  showHtml(page(rp.name, `<h1>${esc(rp.name)}</h1><p class="sub">${esc(data.company.name)} · as of ${r.options.asOf}${r.options.from || r.options.to ? ` · period ${r.options.from || 'start'} to ${r.options.to || r.options.asOf}` : ''}</p>
    <table><tr>${r.columns.map(([, l]) => `<th>${esc(l)}</th>`).join('')}</tr>${r.rows.map(row => `<tr>${r.columns.map(([k]) => `<td>${fmtCell(k, row[k])}</td>`).join('')}</tr>`).join('')}</table>`), rp.name);
}

// Investor updates: compose, keep and open dated updates with numbers filled in from the records.
function updateMetrics() {
  const st = deriveState(data, today()); const ov = capOverview(data, st);
  return [['Total raised to date', money(ov.cash)], ['Fully diluted shares', num(ov.fullyDiluted)], ['Investors', String(ov.investors)], ['Last post-money', ov.byValuation ? money(ov.byValuation) : '—'], ['Stakeholders', String(data.stakeholders.length)]];
}
const PKT_TAG = { prepared: 'draft', 'out for signature': 'sent', ready: 'ready', issued: 'issued', voided: 'voided' };
const ELECTION_TAG = { due: 'due', filed: 'ok', 'filed late': 'warn', missed: 'missed', 'n/a': 'draft', 'not needed': 'draft' };
const PKT_LABEL = { prepared: 'Prepared', 'out for signature': 'Out for signature', ready: 'Signed, ready to issue', issued: 'Shares issued', voided: 'Voided' };
const ELECTION_LABEL = { due: 'Not mailed yet', filed: 'Filed on time', 'filed late': 'Mailed late', missed: 'Deadline missed', 'n/a': '—' };
const ACCEL = { none: 'No acceleration', single: 'Single trigger (full vesting on a sale)', double: 'Double trigger (full vesting on a sale plus termination)' };
// Acceleration inputs shared by the co-founder packet and the restricted stock vesting dialog (the grant form has its own, with the same field names).
function accelInputs(v = {}) {
  const val = (x, dflt) => esc(x == null || x === '' ? dflt : x), mode = v.acceleration || v.accel || 'none';
  return `<label>Acceleration<select name="acceleration">${Object.entries(ACCELERATION).map(([k, l]) => `<option value="${k}" ${k === mode ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select></label>
    <label>Accelerated share <span class="muted">(% of unvested, if acceleration applies)</span><input name="accelPct" type="number" min="1" max="100" value="${val(v.accelPct, 100)}"></label>
    <label>Double-trigger window <span class="muted">(months after a sale)</span><input name="doubleTriggerWindowMonths" type="number" min="0" value="${val(v.doubleTriggerWindowMonths, 12)}"></label>
    <label>Protection before a sale <span class="muted">(months before: a termination this close to a sale still counts)</span><input name="preWindowMonths" type="number" min="0" value="${val(v.preWindowMonths, 3)}"></label>
    <label class="check"><input type="checkbox" name="accelIfNotAssumed" ${v.accelIfNotAssumed ? 'checked' : ''}> Fully vests if the buyer doesn't take over the shares</label>`;
}
// the same terms as the model stores them (percent and windows only when they apply)
const accelFromForm = (d) => { const m = ['single', 'double'].includes(d.acceleration) ? d.acceleration : 'none'; return { acceleration: m, ...(m !== 'none' ? { accelPct: Math.min(100, Math.max(1, +d.accelPct || 100)) } : {}), ...(m === 'double' ? { doubleTriggerWindowMonths: d.doubleTriggerWindowMonths === '' || d.doubleTriggerWindowMonths == null ? 12 : +d.doubleTriggerWindowMonths, preWindowMonths: d.preWindowMonths === '' || d.preWindowMonths == null ? 3 : +d.preWindowMonths } : {}), ...(d.accelIfNotAssumed ? { accelIfNotAssumed: true } : {}) }; };
const packetFromForm = (d) => { const { acceleration, ...rest } = accelFromForm(d); return { accel: acceleration, ...rest }; };
const packetAccel = (p) => ({ acceleration: p.accel || 'none', accelPct: p.accelPct, doubleTriggerWindowMonths: p.doubleTriggerWindowMonths, preWindowMonths: p.preWindowMonths, accelIfNotAssumed: p.accelIfNotAssumed });
function cofounderView(id) {
  if (id) return cofounderPacketView(id);
  const list = [...(data.packets || [])].sort((a, b) => b.created.localeCompare(a.created));
  const people = [...data.stakeholders].sort((a, b) => a.name.localeCompare(b.name));
  return `<div class="head"><h1>Add a co-founder</h1></div>
  <p class="muted">Issue founder shares to a new co-founder in one go: the purchase agreement with vesting, the board consent approving it, the invention and IP assignment, and a guide to the 83(b) election are prepared together as one packet. Track each signature, then issue the shares; the 30-day 83(b) deadline goes on the Deadlines calendar.</p>
  <section class="card"><h2>New co-founder packet</h2><form class="grid-form" data-form="pkt-new">
  <label>Co-founder<select name="holderId"><option value="">New person…</option>${people.map(p => `<option value="${p.id}">${esc(p.name)}</option>`).join('')}</select></label><label>Or new person's name<input name="name"></label><label>Email<input name="email" type="email"></label>
  <label>Shares<input name="shares" type="number" min="1" value="1000000" required></label><label>Price per share<input name="price" type="number" min="0" step="0.00001" value="0.0001" required></label><label>Purchase date<input name="date" type="date" value="${today()}" required></label>
  <label>Vesting months<input name="months" type="number" min="0" value="48"></label><label>Cliff months<input name="cliff" type="number" min="0" value="12"></label>${accelInputs()}
  <label>Prior inventions kept<input name="prior" value="None"></label><button class="btn primary">Prepare packet</button></form></section>
  <section class="card scroll"><h2>Packets</h2><table><thead><tr><th>Co-founder</th><th class="r">Shares</th><th>Purchase date</th><th>Signatures</th><th>Status</th><th>83(b)</th><th></th></tr></thead><tbody>
  ${list.map(p => { const s = packetStatus(p, ui.asOf); return `<tr><td>${holderName(p.holderId)}</td><td class="r">${num(p.shares)}</td><td>${p.date}</td><td>${s.signed}/${s.signable} ${packetPill(p.id)}</td><td><span class="tag ${PKT_TAG[s.status]}">${PKT_LABEL[s.status]}</span></td><td>${ELECTION_LABEL[s.election]}${s.election === 'due' ? ` <span class="muted">by ${s.due83b}${s.daysLeft >= 0 ? ` (${s.daysLeft} days)` : ''}</span>` : ''}</td><td><a href="#/cofounder/${p.id}">Open</a></td></tr>`; }).join('') || '<tr><td colspan="7" class="muted">No co-founder packets yet.</td></tr>'}
  </tbody></table></section>`;
}
// The newest envelope across a packet's documents, as a pill (nothing when none was sent).
const packetPill = (packetId) => { const e = latestFor(sigEnvs().filter(x => (x.docRef || '').startsWith(`packet:${packetId}:`))); return e ? envPill(e) : ''; };
function cofounderPacketView(id) {
  const p = (data.packets || []).find(x => x.id === id);
  if (!p) return '<p>Packet not found. <a href="#/cofounder">Back</a></p>';
  const s = packetStatus(p, ui.asOf), e = p.election83b || {};
  const commons = data.classes.filter(c => c.kind === 'common');
  return `<div class="head"><h1>Co-founder packet · ${holderName(p.holderId)}</h1><span class="tag ${PKT_TAG[s.status]}">${PKT_LABEL[s.status]}</span><a class="btn ghost" href="#/cofounder">All packets</a></div>
  <div class="kpis">${kpi('Shares', num(p.shares))}${kpi('Purchase price', money(s.purchasePrice, 2))}${kpi('Vesting', `${p.months} months, ${p.cliff}-month cliff`)}${kpi('Signatures', `${s.signed}/${s.signable}`)}</div>
  <p class="muted">${esc(describeAcceleration(packetAccel(p)))}. Purchase date ${p.date}.</p>
  <section class="card scroll"><h2>Documents</h2><table><thead><tr><th>Document</th><th>Status</th><th></th></tr></thead><tbody>
  ${s.docs.map(d => `<tr><td><b>${d.name}</b>${d.needsSig ? '' : ' <span class="muted">(for information, no signature)</span>'}</td><td>${d.needsSig ? `<span class="tag ${d.status === 'prepared' ? 'draft' : d.status}">${d.status[0].toUpperCase() + d.status.slice(1)}</span>${d.signedOn ? ' <span class="muted">' + d.signedOn + '</span>' : d.sentOn ? ' <span class="muted">' + d.sentOn + '</span>' : ''} ${sigFor('packet', p.id, d.key) ? envPill(sigFor('packet', p.id, d.key)) : ''}` : '—'}</td>
  <td><button class="btn ghost small" data-act="pkt-doc" data-id="${p.id}" data-doc="${d.key}">View</button>${sigMenu('packet', p.id, d.key) ? ' ' + rowMenu(d.name, sigMenu('packet', p.id, d.key)) : ''}${!p.voided && !p.txId && d.needsSig && d.status !== 'signed' ? ` <button class="btn small" data-act="pkt-step" data-id="${p.id}" data-doc="${d.key}">${d.status === 'prepared' ? 'Mark sent' : 'Mark signed'}</button>` : ''}</td></tr>`).join('')}
  </tbody></table>${!p.voided && !p.txId && s.signed < s.signable ? `<p><button class="btn" data-act="pkt-sendall" data-id="${p.id}">Send all for signature</button></p>` : ''}</section>
  ${!p.voided && !p.txId ? esignSection(p, s) : ''}
  ${s.status === 'ready' ? `<section class="card"><h2>Issue the shares</h2><p class="muted">Everything is signed. Issuing records the purchase in the transaction ledger and creates the share certificate.</p><form class="grid-form" data-form="pkt-issue" data-id="${p.id}"><label>Share class<select name="classId">${commons.map(c => `<option value="${c.id}">${esc(c.name)}</option>`).join('')}</select></label><button class="btn primary" ${commons.length ? '' : 'disabled'}>Issue ${num(p.shares)} shares</button></form>${commons.length ? '' : '<p class="muted">Add a common share class first in Share classes &amp; plans.</p>'}</section>` : ''}
  ${s.status === 'issued' ? `<section class="card"><p>Shares issued on ${p.date}. <a href="#/certificates">See the certificate →</a></p></section>` : ''}
  ${p.voided ? '' : `<section class="card"><h2>83(b) election <span class="tag ${ELECTION_TAG[s.election]}">${ELECTION_LABEL[s.election]}</span></h2>
  <p class="muted">The election must be mailed to the IRS within 30 days of the purchase date, by ${s.due83b}${s.election === 'due' ? (s.daysLeft >= 0 ? ` (${s.daysLeft} days left)` : '') : ''}. There is no extension. Keep the certified-mail receipt and tracking number as proof.</p>
  <form class="grid-form" data-form="pkt-83b" data-id="${p.id}"><label>Mailed on<input name="mailedOn" type="date" value="${e.mailedOn || ''}" required></label><label>Tracking number<input name="tracking" value="${esc(e.tracking || '')}"></label><label class="check"><input type="checkbox" name="proofSaved" ${e.proofSaved ? 'checked' : ''}> Proof of mailing saved</label><button class="btn">Record filing</button></form></section>`}
  ${!p.voided && !p.txId ? `<p><button class="btn ghost" data-act="pkt-void" data-id="${p.id}">Void this packet</button></p>` : ''}`;
}
function esignSection(p, s) {
  const es = data.esign || {}, base = (es.url || 'https://your-signudoc-site').replace(/\/+$/, '');
  const titles = Object.fromEntries(PACKET_DOCS.map(([k, n]) => [k, n]));
  const msg = ui.esignMsg; ui.esignMsg = '';
  return `<section class="card"><h2>E-signature with SignuDoc</h2>
  <p class="muted">Send each document through your own SignuDoc site. Save the document as a PDF (View, then print to PDF), and have your server or connector post it with the request below to <code>POST ${esc(base)}/api/v1/envelopes</code>, using the request key shown so a retry never sends twice. The SignuDoc API key stays on that server, never in this browser. Signers, signature, name and date fields, and a link back to this packet are filled in for you.</p>
  <form class="grid-form" data-form="esign-url"><label>Your SignuDoc address<input name="url" type="url" value="${esc(es.url || '')}" placeholder="https://sign.example.com"></label><label>Send at once<select name="send"><option value="">Create as draft</option><option value="1" ${es.send ? 'selected' : ''}>Send right away</option></select></label><button class="btn">Save</button>${es.url ? ` <a class="btn ghost" href="${esc(base)}" target="_blank" rel="noopener">Open SignuDoc</a>` : ''}</form>
  ${s.docs.filter(d => d.needsSig).map(d => { const req = envelopeRequest(data, p, d.key, { title: `${titles[d.key]} · ${data.stakeholders.find(x => x.id === p.holderId)?.name || ''}`, send: !!es.send }); const missing = req.signers.filter(x => !x.email).map(x => x.name); return `<details><summary><b>${titles[d.key]}</b> · ${req.signers.length} signer${req.signers.length === 1 ? '' : 's'}${d.envelopeId ? ` · envelope ${esc(d.envelopeId)}` : ''}${missing.length ? ` <span class="tag warn">Email missing for ${esc(missing.join(', '))}</span>` : ''}</summary>
    <span class="row"><button class="btn small primary" data-act="sign-send" data-kind="packet" data-doc="${d.key}" data-id="${p.id}">Send for signature</button><button class="btn small" data-act="sign-send" data-delivery="embedded" data-kind="packet" data-doc="${d.key}" data-id="${p.id}">Sign here</button></span>
    <p>Status: ${envPill(sigFor('packet', p.id, d.key))}</p>
    <p class="muted">Request key (Idempotency-Key): <code>${esc(idempotencyKey(p, d.key))}</code> <button class="btn ghost small" data-act="esign-copy" data-id="${p.id}" data-doc="${d.key}">Copy request</button></p><pre class="doc-preview">${esc(JSON.stringify(req, null, 2))}</pre></details>`; }).join('')}
  <h3>Update from SignuDoc</h3><p class="muted">Paste an envelope from <code>GET /api/v1/envelopes/{id}</code>, a list from <code>GET /api/v1/envelopes</code>, or a webhook delivery (envelope.sent, signer.signed, envelope.completed, envelope.declined, envelope.voided). Completed envelopes mark the document signed; declined and voided ones are shown so you can resend.</p>
  <form data-form="esign-apply"><textarea name="json" rows="4" placeholder='{"object":"envelope", ...}' required></textarea><button class="btn">Update statuses</button></form>${msg ? `<p class="muted">${esc(msg)}</p>` : ''}</section>`;
}
function packetDoc(p, key) {
  const fs = TEMPLATES.find(t => t.id === 'founderstock'), ip = TEMPLATES.find(t => t.id === 'ip');
  const name = data.stakeholders.find(x => x.id === p.holderId)?.name || '________';
  const s = packetStatus(p, ui.asOf);
  if (key === 'rspa') return renderTemplate(data, fs, { party: p.holderId, shares: p.shares, price: p.price, months: p.months, cliff: p.cliff, date: p.date }).replace('</body>', `<p class="note">${esc(describeAcceleration(packetAccel(p)))}.</p></body>`);
  if (key === 'ciiaa') return renderTemplate(data, ip, { party: p.holderId, prior: p.prior, date: p.date });
  if (key === 'escrow') return renderTemplate(data, TEMPLATES.find(t => t.id === 'escrow'), { party: p.holderId, shares: p.shares, date: p.date });
  if (key === 'assign') return renderTemplate(data, TEMPLATES.find(t => t.id === 'stockassign'), { party: p.holderId, shares: 0, date: '________' });
  if (key === 'consent') return page('Board consent', `<h1>Action by Written Consent of the Board of Directors</h1><p class="sub">${esc(data.company.name)} · ${esc(p.date)}</p>
    <p>The undersigned, being all the directors of the company, adopt the following resolutions without a meeting:</p>
    <p><b>Resolved</b>, that the company sells ${num(p.shares)} shares of common stock to ${esc(name)} at ${price(p.price)} per share (${money(s.purchasePrice, 2)} in total) under a stock purchase agreement in which the shares vest over ${p.months} months with a ${p.cliff}-month cliff, subject to the company's right to buy back unvested shares; ${esc(describeAcceleration(packetAccel(p)).replace(/^./, (x) => x.toLowerCase()))}.</p>
    <p><b>Resolved</b>, that the board has determined the price is at least the fair market value of the shares on this date, and that the shares are issued under an exemption from securities registration.</p>
    <p><b>Resolved</b>, that the company enters into an invention and IP assignment agreement with ${esc(name)}, and the officers are authorized to sign all documents and take all actions needed.</p>${'<div class="sig"><div>Director</div><div>Director</div></div>'}`);
  return page('83(b) election guide', `<h1>Section 83(b) election guide</h1><p class="sub">For ${esc(name)} · shares bought ${esc(p.date)}</p>
    <p>Founder shares that vest over time are taxed as they vest, at their value then, unless you elect under Section 83(b) to be taxed now on the difference between today's value and what you paid. When you pay fair value, as here (${money(s.purchasePrice, 2)} for ${num(p.shares)} shares), that difference is usually zero, so nothing is owed now and later growth can be taxed as a capital gain.</p>
    <h2>Deadline</h2><p><b>Mail the election to the IRS by ${s.due83b}</b>, 30 days after the purchase. It cannot be late or extended.</p>
    <h2>What the election states</h2><ul><li>Your name, address and taxpayer ID</li><li>The property: ${num(p.shares)} shares of common stock of ${esc(data.company.name)}</li><li>The date of transfer (${esc(p.date)}) and the tax year</li><li>The restrictions: vesting over ${p.months} months with the company's repurchase right</li><li>Fair market value at transfer, amount paid, and the amount to include in income (usually $0)</li><li>That copies were given to the company</li></ul>
    <h2>Steps</h2><ol><li>Sign the election.</li><li>Send it by certified mail with return receipt to the IRS office for your state; keep the receipt.</li><li>Give a copy to the company.</li><li>Record the mailing date and tracking number in the packet.</li></ol>
    <p class="note">General information, not tax advice. Ask a tax adviser about your situation.</p>`);
}

const OFFER_LABEL = { draft: 'Draft', sent: 'Sent', signed: 'Signed', funded: 'Funded', withdrawn: 'Withdrawn' };
const OFFER_NEXT = { draft: ['sent', 'Mark sent'], sent: ['signed', 'Mark signed'], signed: ['funded', 'Mark funded'] };
function fundraiseView() {
  const f = data.fundraise || {}, s = fundraiseSummary(data);
  const manage = query().get('manage') === '1' || !f.target;
  const people = [...data.stakeholders].sort((a, b) => a.name.localeCompare(b.name));
  const bar = (v) => `<div class="stack-bar big"><i style="width:${Math.min(100, (v || 0) * 100).toFixed(2)}%;background:var(--vz-good)"></i></div>`;
  return `<div class="head"><h1>SAFE fundraise · ${money(s.raised, 2)}</h1><div class="row"><a class="btn" href="${withQuery('fundraise', { manage: '1' })}">Manage fundraise</a></div></div>
  <p class="muted">Run a SAFE raise from offer to money in the bank. Set the target and standard terms once, create a SAFE for each investor, and move it along as it is sent, signed and funded. Only funded SAFEs count as raised; when one is funded it is recorded in the transaction ledger and the ownership table automatically.</p>
  ${manage ? `<section class="card"><h2>Manage fundraise</h2><form class="grid-form" data-form="fr-terms"><label>Target amount<input name="target" type="number" min="0" step="1000" value="${f.target || ''}" required></label><label>Post-money valuation cap<input name="cap" type="number" min="0" step="1000" value="${f.cap || ''}"></label><label>Discount %<input name="discount" type="number" min="0" max="90" step="1" value="${f.discount ? f.discount * 100 : ''}"></label><label>Close by<input name="closeBy" type="date" value="${f.closeBy || ''}"></label><button class="btn primary">Save terms</button>${f.target ? ' <a class="btn ghost" href="#/fundraise">Cancel</a>' : ''}</form></section>` : ''}
  <div class="kpis">${kpi('Raised (funded)', money(s.raised))}${kpi('Committed (signed + funded)', money(s.committed))}${kpi('Target', s.target ? money(s.target) : '—')}${kpi('Still to find', s.remaining == null ? '—' : money(s.remaining))}${kpi('Investors own at conversion', s.stakeCommitted ? pct(s.stakeCommitted) : '—')}</div>
  ${s.target ? `<section class="card"><div class="row between"><b>${pct(s.pctOfTarget || 0, 0)} of target raised</b><span class="muted">${f.closeBy ? 'Close by ' + f.closeBy : ''}${f.cap ? ` · ${money(f.cap)} post-money cap` : ''}${f.discount ? ` · ${pct(f.discount, 0)} discount` : ''}</span></div>${bar(s.pctOfTarget)}
  <p class="muted">If every open offer is signed and funded, SAFE investors will own about ${pct(s.stakeIfAll)} of the company when the SAFEs convert (amount ÷ post-money cap for each).</p></section>` : ''}
  <section class="card"><h2>Create SAFE</h2><form class="grid-form" data-form="fr-offer"><label>Investor<select name="holderId"><option value="">New investor…</option>${people.map(p => `<option value="${p.id}">${esc(p.name)}</option>`).join('')}</select></label><label>Or new investor's name<input name="name" placeholder="Name"></label><label>Amount<input name="amount" type="number" min="1" step="1" required></label><label>Cap (blank = standard)<input name="cap" type="number" min="0" step="1000" placeholder="${f.cap || ''}"></label><label>Discount % (blank = standard)<input name="discount" type="number" min="0" max="90" step="1" placeholder="${f.discount ? f.discount * 100 : ''}"></label><button class="btn primary">Create SAFE</button></form></section>
  <section class="card scroll"><h2>SAFEs in this raise</h2><table><thead><tr><th>Investor</th><th class="r">Amount</th><th class="r">Cap</th><th class="r">Discount</th><th class="r">Stake at cap</th><th>Status</th><th></th></tr></thead><tbody>
  ${s.rows.map(o => `<tr><td>${holderName(o.holderId)}</td><td class="r">${money(o.amount)}</td><td class="r">${o.cap ? money(o.cap) : '—'}</td><td class="r">${o.discount ? pct(o.discount, 0) : '—'}</td><td class="r">${o.stake == null ? '—' : pct(o.stake)}</td><td><span class="tag ${o.status}">${OFFER_LABEL[o.status]}</span> <span class="muted">${o.fundedOn || o.signedOn || o.sentOn || o.created || ''}</span></td>
  <td>${OFFER_NEXT[o.status] ? `<button class="btn small" data-act="fr-next" data-id="${o.id}">${OFFER_NEXT[o.status][1]}</button> ` : ''}<button class="btn ghost small" data-act="fr-print" data-id="${o.id}">Terms</button>${o.status !== 'funded' && o.status !== 'withdrawn' ? ` <button class="btn ghost small" data-act="fr-withdraw" data-id="${o.id}">Withdraw</button>` : ''}${o.status === 'draft' || o.status === 'withdrawn' ? ` <button class="btn ghost small" data-act="fr-del" data-id="${o.id}">Remove</button>` : ''}</td></tr>`).join('') || '<tr><td colspan="7" class="muted">You haven\'t created any SAFEs in this raise yet.</td></tr>'}
  </tbody></table>
  <p class="muted">Pipeline: ${OFFER_FLOW.map(k => `${OFFER_LABEL[k]} ${s.byStatus[k].count} (${money(s.byStatus[k].amount)})`).join(' · ')}${s.byStatus.withdrawn.count ? ` · Withdrawn ${s.byStatus.withdrawn.count}` : ''}</p></section>`;
}
function offerTermsDoc(o) {
  const inv = data.stakeholders.find(x => x.id === o.holderId);
  return page('SAFE terms', `<h1>SAFE terms summary</h1><p class="sub">${esc(data.company.name)} · ${today()}</p>
  <table><tbody><tr><th>Investor</th><td>${esc(inv?.name || '')}</td></tr><tr><th>Purchase amount</th><td>${money(o.amount, 2)}</td></tr><tr><th>Post-money valuation cap</th><td>${o.cap ? money(o.cap) : 'None'}</td></tr><tr><th>Discount</th><td>${o.discount ? pct(o.discount, 0) : 'None'}</td></tr><tr><th>Ownership at conversion, at the cap</th><td>${o.stake == null ? '—' : pct(o.stake)} of the company, before any new money in the priced round</td></tr><tr><th>Status</th><td>${OFFER_LABEL[o.status]}</td></tr></tbody></table>
  <p class="note">A summary for discussion, not the agreement itself. On the next priced round the SAFE converts at the lower of the cap price and the discounted round price.</p>`);
}

function investorList() { const st = deriveState(data, today()); const paid = new Set(capTable(data, st).rows.filter(r => r.cash > 0).map(r => r.holderId)); return data.stakeholders.filter(s => paid.has(s.id) || (s.relationship || '').toLowerCase() === 'investor'); }
function updatesView() {
  const list = [...(data.updates || [])].sort((a, b) => b.date.localeCompare(a.date));
  const edit = (data.updates || []).find(u => u.id === query().get('edit'));
  const u = edit || { subject: `${data.company.name} update · ${new Date().toLocaleString('en-US', { month: 'long', year: 'numeric' })}`, date: today(), highlights: '', lowlights: '', asks: '', metrics: true, recipients: investorList().map(s => s.id) };
  const inv = investorList();
  return `<div class="head"><h1>Investor updates</h1></div>
  <p class="muted">A short regular update keeps investors close. Key numbers are filled in from your records when the update opens.</p>
  <section class="card"><h2>${edit ? 'Edit update' : 'New update'}</h2><form class="stack" data-form="upd" data-id="${edit ? edit.id : ''}">
    <div class="grid-form"><label>Subject<input name="subject" value="${esc(u.subject)}" required></label><label>Date<input name="date" type="date" value="${u.date}" required></label></div>
    <label>Highlights<textarea name="highlights" rows="4" placeholder="Wins, launches, hires, revenue">${esc(u.highlights)}</textarea></label>
    <label>Challenges<textarea name="lowlights" rows="3">${esc(u.lowlights)}</textarea></label>
    <label>How investors can help<textarea name="asks" rows="3" placeholder="Introductions, hiring, advice">${esc(u.asks)}</textarea></label>
    <label class="check"><input type="checkbox" name="metrics" ${u.metrics ? 'checked' : ''}> Include key numbers (raised, fully diluted shares, investors, last post-money)</label>
    <fieldset><legend>Recipients</legend>${inv.length ? inv.map(s => `<label class="check"><input type="checkbox" name="recipients" value="${s.id}" ${u.recipients.includes(s.id) ? 'checked' : ''}> ${esc(s.name)}${s.email ? '' : ' <span class="muted">(no email)</span>'}</label>`).join('') : '<p class="muted">No investors yet: anyone who has paid in, or whose relationship is investor, appears here.</p>'}</fieldset>
    <div class="row"><button class="btn primary">${edit ? 'Save' : 'Save update'}</button>${edit ? '<a class="btn" href="#/updates">Cancel</a>' : ''}</div></form></section>
  <section class="card scroll"><h2>Sent and draft updates</h2>${list.length ? `<table><thead><tr><th>Date</th><th>Subject</th><th class="r">Recipients</th><th></th></tr></thead><tbody>${list.map(x => `<tr><td>${x.date}</td><td>${esc(x.subject)}</td><td class="r">${x.recipients.length}</td><td class="row"><button class="btn small" data-act="upd-open" data-id="${x.id}">Open</button><button class="btn small" data-act="upd-mail" data-id="${x.id}">Email draft</button><a class="btn small" href="#/updates?edit=${x.id}">Edit</a><button class="btn small danger" data-act="upd-del" data-id="${x.id}">Delete</button></td></tr>`).join('')}</tbody></table>` : emptyState('No updates sent', 'Investors read silence as bad news. Draft the first update; the figures come straight from the ledger.')}
  <p class="muted">"Email draft" opens your own email program with the recipients in Bcc and the text filled in; nothing is sent from here.</p></section>`;
}

// Data rooms are now packages (packages.js). The ownership summary, funding history and incumbency are still drawn here,
// as one function used by genHtml().
function roomSection(key) {
  const st = deriveState(data, today()); const ct = capTable(data, st);
    if (key === 'ownership') return { title: 'Ownership summary', html: `<p>As of ${today()}.</p><table><tr><th>Class</th><th>Shares</th><th>% fully diluted</th></tr>${classOwnership(data, st).map(r => `<tr><td>${esc(r.name)}</td><td>${num(r.shares)}</td><td>${pct(r.pctFD)}</td></tr>`).join('')}</table><table><tr><th>Stakeholder</th><th>Shares</th><th>Options</th><th>% fully diluted</th></tr>${ct.rows.map(r => `<tr><td>${holderName(r.holderId)}</td><td>${num(r.shares)}</td><td>${num(r.options)}</td><td>${pct(r.pctFD)}</td></tr>`).join('')}<tr><td>Pool available</td><td></td><td>${num(ct.poolAvailable)}</td><td>${pct(ct.poolAvailable / (ct.fullyDiluted || 1))}</td></tr></table>` };
    if (key === 'rounds') return { title: 'Funding history', html: roundsTable(fundingRounds(data)) };
    if (key === 'incumbency') { const total = st.certs.reduce((a, c) => a + c.shares, 0); const by = {}; for (const c of st.certs) by[c.holderId] = (by[c.holderId] || 0) + c.shares; return { title: 'Certificate of incumbency', html: incumbencyDoc(data, Object.entries(by).map(([holderId, shares]) => ({ holderId, shares, pct: total ? shares / total : 0 })).sort((a, b) => b.shares - a.shares), today()) }; }
  return null;
}
// Deal rooms need the server's portal; a browser-only company keeps the zip preset.
function dataroomView() { return serverMode() && storeCanWrite() && currentCompany() ? dealRoomsPage({ data, companyId: currentCompany().id, render: () => render() }) : packagesPage(pkgCtx(), DATA_ROOM_PRESET); }
const kpi = (l, v) => `<div class="kpi"><span>${l}</span><b>${v}</b></div>`;

// Sorting, search and paging live in the address (?ordering=-fd&page=1&page_size=50&search=),
// the same way the by-stakeholder table keeps them, so a view can be bookmarked.
const TABLE_DEFAULTS = { employees: { ordering: 'name', page_size: '15' }, decisions: { ordering: '-at', page_size: '25' } };
function tableQuery(rows, keyOf) {
  const q = query(); const def = TABLE_DEFAULTS[route()[0]] || {};
  const search = (q.get('search') || '').trim().toLowerCase();
  const ordering = q.has('ordering') ? q.get('ordering') : (def.ordering || '');
  const pageSize = Math.max(1, +q.get('page_size') || +def.page_size || 50);
  const rel = q.get('relationship') || '';
  let list = search ? rows.filter(r => keyOf(r, 'name').toLowerCase().includes(search)) : rows.slice();
  if (rel) list = list.filter(r => keyOf(r, 'relationship') === rel);
  if (ordering) {
    const desc = ordering.startsWith('-'); const field = ordering.replace(/^-/, '');
    list.sort((a, b) => { const x = keyOf(a, field), y = keyOf(b, field); const c = typeof x === 'string' ? x.localeCompare(y) : x - y; return desc ? -c : c; });
  }
  const pages = Math.max(1, Math.ceil(list.length / pageSize));
  const page = Math.min(pages, Math.max(1, +q.get('page') || 1));
  return { list: list.slice((page - 1) * pageSize, page * pageSize), total: list.length, page, pages, pageSize, search: q.get('search') || '', ordering };
}
function withQuery(base, changes) {
  const q = query();
  for (const [k, v] of Object.entries(changes)) q.set(k, v);
  if (!q.get('sel')) q.delete('sel'); // no selection: no ?sel= in the address
  const def = TABLE_DEFAULTS[base] || {};
  for (const k of ['ordering', 'page', 'page_size', 'search']) if (!q.has(k)) q.set(k, k === 'page' ? '1' : k === 'page_size' ? (def.page_size || '50') : k === 'ordering' ? (def.ordering || '') : '');
  return '#/' + base + '?' + q.toString();
}
function sortHead(base, field, label, ordering, cls = 'r') {
  const next = ordering === field ? '-' + field : ordering === '-' + field ? '' : field;
  const mark = ordering === field ? '<i aria-label="ascending"></i>' : ordering === '-' + field ? '<i class="down" aria-label="descending"></i>' : '';
  return `<th class="${cls}"><a class="sort" href="${withQuery(base, { ordering: next, page: 1 })}">${label}${mark}</a></th>`;
}

// Columns the ownership table can show; the chosen set lives in the address (?cols=) so a saved
// view or bookmark brings it back.
const CAP_COLS = [['txs', 'Transactions'], ['classes', 'Security classes'], ['shares', 'Outstanding'], ['pctOutstanding', 'Outstanding ownership'], ['fd', 'Fully diluted'], ['pctFD', 'Fully diluted ownership'], ['cash', 'Amount invested']];
const DEFAULT_CAP_COLS = ['txs', 'classes', 'shares', 'pctOutstanding', 'fd', 'pctFD', 'cash'];
function capCols() {
  const q = query().get('cols');
  const list = q ? q.split(',').filter(k => CAP_COLS.some(([c]) => c === k)) : DEFAULT_CAP_COLS;
  return list.length ? list : DEFAULT_CAP_COLS;
}
// Each holding behind a stakeholder's row: certificates, outstanding option grants and SAFEs/notes.
function holderItems(st, id) {
  const cls = (cid) => data.classes.find(c => c.id === cid);
  return [
    ...st.certs.filter(c => c.holderId === id).map(c => ({ date: c.date, label: c.label, cls: cls(c.classId)?.name || '', short: cls(c.classId)?.prefix || cls(c.classId)?.name || '', shares: c.shares, fd: c.shares, cash: c.shares * c.price })),
    ...st.grants.filter(g => g.holderId === id && g.outstanding > 0).map(g => ({ date: g.date, label: g.label, cls: `Options (${g.optionType})`, short: 'Options', shares: 0, fd: g.outstanding, cash: 0 })),
    ...st.safes.filter(s => s.holderId === id && s.status === 'outstanding').map(s => ({ date: s.date, label: s.label, cls: s.kind === 'note' ? 'Convertible note (not in fully diluted)' : 'SAFE (not in fully diluted)', short: s.kind === 'note' ? 'Note' : 'SAFE', shares: 0, fd: 0, cash: s.amount })),
  ].sort((a, b) => a.date.localeCompare(b.date));
}
function captable() {
  const st = deriveState(data, ui.asOf); const ct = capTable(data, st);
  const classes = data.classes;
  const base = 'captable';
  const view = query().get('view') || 'stakeholder';
  const nameOf = (id) => data.stakeholders.find(s => s.id === id)?.name || '';
  const relOf = (id) => data.stakeholders.find(s => s.id === id)?.relationship || '';
  const rels = [...new Set(data.stakeholders.map(s => s.relationship))].sort();
  const relNow = query().get('relationship') || '';
  const t = tableQuery(ct.rows, (r, f) => f === 'txs' ? holderItems(st, r.holderId).length : f === 'name' ? nameOf(r.holderId) : f === 'relationship' ? relOf(r.holderId) : f.startsWith('cls_') ? (r.byClass[f.slice(4)] || 0) : (r[f] ?? 0));
  const pager = `<div class="pager"><span class="muted">${t.total ? `${(t.page - 1) * t.pageSize + 1}–${Math.min(t.total, t.page * t.pageSize)} of ${t.total}` : 'No matches'}</span>
    <a class="btn small ${t.page <= 1 ? 'off' : ''}" href="${withQuery(base, { page: t.page - 1 })}">‹ Prev</a>
    <span>Page ${t.page} of ${t.pages}</span>
    <a class="btn small ${t.page >= t.pages ? 'off' : ''}" href="${withQuery(base, { page: t.page + 1 })}">Next ›</a>
    <label class="asof">Rows <select data-pagesize>${[10, 25, 50, 100].map(n => `<option ${n === t.pageSize ? 'selected' : ''}>${n}</option>`).join('')}</select></label></div>`;
  const kinds = classKinds(); const startOf = {}; { let at = 0; for (const r of ct.rows) { startOf[r.holderId] = at; at += r.pctFD; } startOf.__pool = at; }
  const figure = ct.fullyDiluted ? `<section class="hero">${view === 'class'
    ? gauge({ segments: classSegments(ct), total: ct.fullyDiluted, title: 'Fully diluted ownership by class', idle: { pct: num(ct.fullyDiluted), name: 'Fully diluted shares', val: `by class of security · as of ${ui.asOf}`, detail: `${num(ct.outstanding)} issued · ${num(ct.optionsOut)} granted · ${num(ct.poolAvailable)} reserved` } })
    : gauge({ segments: ownershipSegments(ct), total: ct.fullyDiluted, idle: { pct: num(ct.fullyDiluted), name: 'Fully diluted shares', val: `by holder · as of ${ui.asOf}`, detail: 'Move along the scale, or over a row, to read one position' } })}
    <div class="gauge-foot">${vizKey()}</div></section>` : '';
  return `<div class="head"><h1>Ownership table</h1><div class="row"><button class="btn" data-act="csv">Export CSV</button></div></div>${figure}
  ${(() => { const hc = [...healthChecks(data, st), ...valuationAlerts(data, st).filter(a => a.kind !== 'grant-below-fmv').map(a => ({ level: a.level, text: a.text }))]; const errs = hc.filter(i => i.level === 'error').length, warns = hc.filter(i => i.level === 'warning').length;
    return `<details class="card health ${errs ? 'bad' : warns ? 'warn' : 'ok'}"><summary>Data health: ${hc.length ? `${errs} problem${errs === 1 ? '' : 's'}, ${warns} warning${warns === 1 ? '' : 's'}, ${hc.length - errs - warns} note${hc.length - errs - warns === 1 ? '' : 's'}` : 'no issues found'}</summary>
    ${hc.length ? `<ul class="issues">${hc.map(i => `<li class="${i.level}"><b>${i.level}</b> ${esc(i.text)}</li>`).join('')}</ul>` : '<p class="muted">Every check passed.</p>'}</details>`; })()}
  <div class="row quick"><a href="#/ledger">Financing history</a><a href="#/safemodel">Model SAFE dilution</a><a href="#/round">Model a round</a><a href="#/safes">SAFEs</a><a href="#/waterfall">Exit payout</a></div>
  <nav class="tabs" aria-label="Cap table views"><a href="${withQuery(base, { view: 'stakeholder' })}" class="${view !== 'class' ? 'on' : ''}">By stakeholder</a><a href="${withQuery(base, { view: 'class' })}" class="${view === 'class' ? 'on' : ''}">By share class</a></nav>
  ${view === 'class' ? '' : `<div class="toolbar"><form class="row searchbar" data-form="ctsearch"><input name="search" type="search" placeholder="Search stakeholders" value="${esc(t.search)}" aria-label="Search stakeholders"><button class="btn">Search</button><label class="asof">Filter <select data-relfilter aria-label="Filter by relationship"><option value="">All stakeholders</option>${rels.map(r => `<option value="${esc(r)}" ${r === relNow ? 'selected' : ''}>${esc(r)}</option>`).join('')}</select></label>${t.search ? `<a class="btn ghost" href="${withQuery(base, { search: '', page: 1 })}">Clear</a>` : ''}</form>`}
  ${view === 'class' ? '' : (() => {
    if (!st.certs.length && !st.safes.length && !st.grants.length) return `</div><section class="card">${emptyState('An empty scale', 'No one holds anything as of this date. Issue the founders their shares, or record a SAFE, and the table draws itself from the ledger.', '<a class="btn primary" href="#/setup/shareholders">Add shareholders</a><a class="btn" href="#/certificates">Issue shares</a><a class="btn" href="#/safes">Record a SAFE</a>')}</section>`;
    const cols = capCols(); const on = (k) => cols.includes(k);
    const views = (data.savedViews || []).filter(v => v.page === base);
    const cell = (k, v) => v[k] === '' || v[k] == null ? `<td class="${k === 'classes' ? '' : 'r'}">${v[k] == null && !['txs', 'classes', 'cash'].includes(k) ? '—' : ''}</td>`
      : k === 'classes' ? `<td>${esc(v.classes)}</td>` : k.startsWith('pct') ? `<td class="r">${pct(v[k])}</td>` : k === 'cash' ? `<td class="r">${money(v.cash, 2)}</td>` : `<td class="r">${num(v[k])}</td>`;
    const cells = (v) => CAP_COLS.filter(([k]) => on(k)).map(([k]) => cell(k, v)).join('');
    const heads = CAP_COLS.filter(([k]) => on(k)).map(([k, l]) => k === 'classes' ? `<th>${l}</th>` : sortHead(base, k, l, t.ordering)).join('');
    const tools = `<div class="row searchbar">${views.length ? `<label class="asof">Saved views <select data-savedview aria-label="Saved views"><option value="">Choose…</option>${views.map(v => `<option value="${v.id}">${esc(v.name)}</option>`).join('')}</select></label>` : ''}
      <details class="pop"><summary class="btn">Columns</summary><div class="pop-body">${CAP_COLS.map(([k, l]) => `<label class="check"><input type="checkbox" data-capcol="${k}" ${on(k) ? 'checked' : ''}> ${l}</label>`).join('')}<a href="${withQuery(base, { cols: DEFAULT_CAP_COLS.join(',') })}">Reset columns</a></div></details>
      <details class="pop"><summary class="btn">Save view</summary><div class="pop-body"><form class="stack" data-form="saveview"><label>View name<input name="name" required placeholder="e.g. Investors, fully diluted"></label><button class="btn primary">Save current view</button></form>
        ${views.length ? `<ul class="issues">${views.map(v => `<li>${esc(v.name)} <button class="btn ghost small" data-act="delview" data-id="${v.id}">Remove</button></li>`).join('')}</ul>` : ''}<p class="muted">A view keeps the columns, sorting, search, filter and page size.</p></div></details></div>`;
    const body = t.list.map(r => {
      const open = ui.expanded.has(r.holderId); const its = holderItems(st, r.holderId);
      const main = { txs: its.length, classes: [...new Set(its.map(i => i.short))].join(', '), shares: r.shares, pctOutstanding: r.pctOutstanding, fd: r.fd, pctFD: r.pctFD, cash: r.cash };
      return `<tr data-holder="${r.holderId}"${open ? ' class="open"' : ''}><td class="exp"><button class="btn ghost small" data-act="expand" data-id="${r.holderId}" aria-expanded="${open}" aria-label="${open ? 'Collapse' : 'Expand'} row ${holderName(r.holderId)}">${ICON.chev}</button></td><td><a href="#/stakeholder/${r.holderId}">${holderName(r.holderId)}</a></td><td class="scale">${positionBar(startOf[r.holderId] || 0, r.pctFD, rowKind(r, kinds))}</td>${cells(main)}</tr>`
        + (open ? its.map(i => `<tr class="sub"><td></td><td>${esc(i.label)} <span class="muted fig">${i.date}</span></td><td></td>${cells({ txs: '', classes: i.cls, shares: i.shares || null, pctOutstanding: i.shares ? i.shares / (ct.outstanding || 1) : null, fd: i.fd || null, pctFD: i.fd ? i.fd / (ct.fullyDiluted || 1) : null, cash: i.cash || '' })}</tr>`).join('')
          + `<tr class="sub total"><td></td><td>Subtotal</td><td></td>${cells(main)}</tr>` : '');
    }).join('');
    const totalTx = ct.rows.reduce((a, r) => a + holderItems(st, r.holderId).length, 0);
    return `${tools}</div><section class="card scroll"><table><thead><tr><th class="exp"><button class="btn ghost small" data-act="expandall" aria-expanded="${!!(t.list.every(r => ui.expanded.has(r.holderId)) && t.list.length)}" aria-label="Expand or collapse all rows">${ICON.chev}</button></th>${sortHead(base, 'name', `Stakeholder (${ct.rows.length})`, t.ordering, '')}<th class="scale" title="Where each holding sits between 0 and 100% of fully diluted shares">Scale</th>${heads}</tr></thead><tbody>
    ${body}
    <tr class="pool-row" data-holder="__pool"><td></td><td>Available in option pool</td><td class="scale">${positionBar(startOf.__pool, ct.poolAvailable / (ct.fullyDiluted || 1), 'pool')}</td>${cells({ txs: '', classes: '', shares: null, pctOutstanding: null, fd: ct.poolAvailable, pctFD: ct.poolAvailable / (ct.fullyDiluted || 1), cash: '' })}</tr>
    </tbody><tfoot><tr><td></td><td>Total for the company</td><td></td>${cells({ txs: totalTx, classes: '', shares: ct.outstanding, pctOutstanding: 1, fd: ct.fullyDiluted, pctFD: 1, cash: ct.rows.reduce((a, r) => a + r.cash, 0) })}</tr></tfoot></table>${pager}</section>`;
  })()}
  ${view === 'class' ? `<section class="card"><h2>By share class</h2>` : '<section class="card hidden-print" hidden><h2>By share class</h2>'}<table><thead><tr><th>Class</th><th class="r">Authorized</th><th class="r">Issued</th><th class="r">Remaining</th><th class="r">Original issue price</th><th>Preference</th></tr></thead><tbody>
  ${classes.map(c => `<tr><td>${esc(c.name)}</td><td class="r">${num(c.authorized)}</td><td class="r">${num(ct.classTotals[c.id] || 0)}</td><td class="r">${num(c.authorized - (ct.classTotals[c.id] || 0))}</td><td class="r">${price(c.issuePrice)}</td><td>${c.kind === 'preferred' ? `${c.liqPref}x, ${c.participating ? 'participating' + (c.participationCap ? ` (cap ${c.participationCap}x)` : '') : 'non-participating'}, seniority ${c.seniority}` : '—'}</td></tr>`).join('')}
  </tbody></table>${st.safes.filter(s => s.status === 'outstanding').length ? `<p class="muted">Outstanding SAFEs are not counted in fully diluted shares until they convert. See <a href="#/safes">SAFEs</a>.</p>` : ''}</section>
  ${view === 'class' ? `<section class="card"><h2>Convertibles</h2>${st.safes.filter(s => s.status === 'outstanding').length ? safeTable(st.safes.filter(s => s.status === 'outstanding')) + `<p class="muted">Total outstanding: ${money(st.safes.filter(s => s.status === 'outstanding').reduce((a, s) => a + s.amount, 0))}</p>` : '<p class="muted">No outstanding convertibles as of this date.</p>'}</section>` : ''}`;
}

// Issue equity: issuances are prepared as named draft sets, checked as a batch, approved,
// then written to the ledger together. Drafts don't touch the cap table until issued.
const DRAFT_STATUS = { draft: 'Draft', approved: 'Approved', issued: 'Issued' };
function drafts() { return data.drafts || (data.drafts = []); }
function issueEquity() {
  const list = [...drafts()].sort((a, b) => (b.updated || '').localeCompare(a.updated || ''));
  return `<div class="head"><h1>Issue equity</h1></div>
  <p class="muted">Prepare several issuances together as a draft set, check them against what's authorized and available, approve, then issue them to the ledger in one step.</p>
  <details class="card" ${list.length ? '' : 'open'}><summary>New draft set</summary><form class="grid-form" data-form="dr-new">
    <label>Draft name<input name="name" required placeholder="e.g. Q1 new hire grants"></label>
    <label>Security type<select name="kind"><option value="options">Options</option><option value="shares">Shares</option></select></label>
    <button class="btn primary">Create</button></form>
    <p class="muted">SAFEs and convertible notes are recorded on <a href="#/safes">SAFEs &amp; notes</a>.</p></details>
  <section class="card scroll"><table><thead><tr><th>Draft name</th><th>Type</th><th>Status</th><th class="r">Number of securities</th><th>Last updated</th><th>Actions</th></tr></thead><tbody>
  ${list.map(s => `<tr><td><a href="#/draft/${s.id}">${esc(s.name)}</a></td><td>${s.kind === 'shares' ? 'Shares' : 'Options'}</td><td><span class="tag ${s.status}">${DRAFT_STATUS[s.status]}</span></td><td class="r">${num(s.rows.reduce((a, r) => a + r.shares, 0))}</td><td>${(s.updated || '').slice(0, 10)}</td><td><a href="#/draft/${s.id}">${s.status === 'issued' ? 'View' : 'Manage'}</a></td></tr>`).join('') || '<tr><td colspan="6" class="muted">No draft sets yet.</td></tr>'}
  </tbody></table></section>`;
}
// Equity in waiting: promised to someone still inside a waiting period (an advisor's first three months, say). Kept apart
// from the ledger and the cap table until it is issued through a draft set. The rules are in model.js (promisedEquity).
const WAIT_STATUS = { waiting: ['pending', 'Waiting'], ready: ['ok', 'Ready to issue'], drafting: ['draft', 'Draft set open'], issued: ['issued', 'Issued'], cancelled: ['declined', 'Cancelled'] };
const waitWhat = (p) => `${num(p.shares)} ${p.form === 'shares' ? `${clsName(p.classId)} shares` : 'options'}`;
const waitVest = (p) => p.months ? `${p.months} months from ${p.agreedOn}${p.cliffMonths ? `, ${p.cliffMonths}-month cliff` : ''}` : 'No vesting';
function waitingView() {
  const st = deriveState(data, today()), sum = promisedSummary(data, st), all = promisedEquity(data, today()).sort((a, b) => a.eligibleOn.localeCompare(b.eligibleOn));
  const open = all.filter(isOpenPromise), closed = all.filter(p => !isOpenPromise(p)), can = storeCanWrite();
  const e = can ? (data.promised || []).find(p => p.id === query().get('edit')) : null;
  const v = (k, dflt) => esc(e?.[k] ?? dflt), sel = (list, cur) => list.map(x => `<option value="${esc(x.id)}"${x.id === cur ? ' selected' : ''}>${esc(x.name)}</option>`).join('');
  const row = (p) => `<tr><td><a href="#/stakeholder/${esc(p.holderId)}">${holderName(p.holderId)}</a>${p.agreement ? `<div class="muted">${esc(p.agreement)}</div>` : ''}</td><td>${waitWhat(p)}<div class="muted">${esc(waitVest(p))}</div></td><td>${esc(p.agreedOn)}</td><td>${esc(p.eligibleOn)}${p.status === 'waiting' ? `<div class="muted">${p.daysLeft} day${p.daysLeft === 1 ? '' : 's'} left</div>` : ''}</td><td><span class="tag ${WAIT_STATUS[p.status][0]}">${WAIT_STATUS[p.status][1]}</span>${p.status === 'issued' ? ` <span class="muted">${esc(p.issuedOn || '')}</span>` : p.status === 'cancelled' ? ` <span class="muted">${esc(p.cancelledOn)}${p.cancelReason ? ', ' + esc(p.cancelReason) : ''}</span>` : ''}${p.note ? `<div class="muted">${esc(p.note)}</div>` : ''}</td><td>${p.draftId && ['drafting', 'issued'].includes(p.status) ? `<a class="btn small" href="#/draft/${esc(p.draftId)}">Open draft set</a>` : ''}${can && ['waiting', 'ready'].includes(p.status) ? `<button class="btn small ${p.status === 'ready' ? 'primary' : ''}" data-wait="issue" data-id="${esc(p.id)}">Prepare to issue</button> <a class="btn small" href="#/waiting?edit=${encodeURIComponent(p.id)}">Edit</a> <button class="btn small danger" data-wait="cancel" data-id="${esc(p.id)}">Cancel</button>` : ''}</td></tr>`;
  const table = (list) => `<table><thead><tr><th>Person</th><th>Promised</th><th>Agreed</th><th>Can be issued from</th><th>Status</th><th><span class="sr">Actions</span></th></tr></thead><tbody>${list.map(row).join('')}</tbody></table>`;
  return `<div class="head"><h1>Equity in waiting</h1></div>
  <p class="muted">Equity you have agreed to give someone who is still inside a waiting period, such as an advisor in their first three months. It is <b>not issued</b>: it is left out of the cap table, the ledger and the holder portal until you issue it.</p>
  <div class="kpis">${kpi('People waiting', new Set(open.map(p => p.holderId)).size)}${kpi('Promised, not issued', num(sum.total))}${kpi('Ready to issue', sum.ready)}</div>
  ${sum.short.map(s => `<p class="card error" role="alert">${esc(s.name)} has ${num(s.available)} left to grant, but ${num(s.want)} are promised from it. Increase the plan before issuing them all.</p>`).join('')}
  <section class="card scroll">${open.length ? table(open) : '<p class="muted">Nobody is waiting for equity.</p>'}</section>
  ${can ? `<details class="card" ${e || !all.length ? 'open' : ''}><summary>${e ? `Edit the promise to ${holderName(e.holderId)}` : 'Add equity in waiting'}</summary>${data.stakeholders.length ? '' : '<p class="muted">Add the person under <a href="#/stakeholders">Stakeholders</a> first.</p>'}<form class="grid-form" data-form="wait-save" data-id="${v('id', '')}">
    <label>Person<select name="holderId" required><option value="">Choose…</option>${sel(data.stakeholders, e?.holderId)}</select></label>
    <label>What they will get<select name="form"><option value="options"${e?.form === 'shares' ? '' : ' selected'}>Options (NSO)</option><option value="shares"${e?.form === 'shares' ? ' selected' : ''}>Shares (restricted stock)</option></select></label>
    <label>How many<input name="shares" type="number" min="1" step="1" value="${v('shares', '')}" required></label>
    <label>Equity plan <span class="muted">(for options)</span><select name="poolId">${sel(data.pools, e?.poolId) || '<option value="">No plan yet</option>'}</select></label>
    <label>Share class <span class="muted">(for shares)</span><select name="classId">${sel(data.classes, e?.classId)}</select></label>
    <label>Date of the agreement<input name="agreedOn" type="date" value="${v('agreedOn', today())}" required></label>
    <label>Waiting period (months)<input name="waitMonths" type="number" min="0" step="1" value="${v('waitMonths', 3)}" required></label>
    <label>Vesting months<input name="months" type="number" min="0" step="1" value="${v('months', 24)}" required></label>
    <label>Cliff months<input name="cliffMonths" type="number" min="0" step="1" value="${v('cliffMonths', 3)}" required></label>
    <label>Agreement <span class="muted">(optional)</span><input name="agreement" maxlength="200" value="${v('agreement', '')}" placeholder="e.g. Advisor agreement"></label>
    <label>Note <span class="muted">(optional)</span><input name="note" maxlength="500" value="${v('note', '')}"></label>
    <button class="btn primary">${e ? 'Save changes' : 'Add'}</button>${e ? ' <a class="btn" href="#/waiting">Stop editing</a>' : ''}</form>
    <p class="muted">Vesting counts from the date of the agreement. The exercise price is set when you issue, from the 409A value in effect then.</p></details>` : ''}
  ${closed.length ? `<details class="card scroll"><summary>Issued and cancelled (${closed.length})</summary>${table(closed)}</details>` : ''}`;
}
app.addEventListener('click', async (ev) => {
  const b = ev.target.closest('[data-wait]'); if (!b || !user || !data || !storeCanWrite()) return;
  const p = promisedEquity(data, today()).find(x => x.id === b.dataset.id), raw = (data.promised || []).find(x => x.id === b.dataset.id);
  if (!p || !['waiting', 'ready'].includes(p.status)) return;
  const who = data.stakeholders.find(s => s.id === p.holderId)?.name || 'this person';
  if (b.dataset.wait === 'cancel') {
    const reason = await promptDialog(`Cancel the promise to ${who}?`, { text: 'It stays in the history as cancelled. Check what the agreement says before you do this.', label: 'Reason (optional)', confirmLabel: 'Cancel the promise', cancelLabel: 'Keep it', danger: true });
    if (reason === null) return;
    raw.cancelledOn = today(); raw.cancelReason = reason.trim(); save(); render(); toast('Promise cancelled.'); return;
  }
  if (p.status === 'waiting' && !await confirmDialog(`${who} is still in the waiting period`, { text: `It ends on ${p.eligibleOn}. Prepare the equity now anyway?`, confirmLabel: 'Prepare anyway' })) return;
  const f = fmvAt(data, today()), opt = p.form !== 'shares';
  const price = await promptDialog(opt ? 'Exercise price per option' : 'Price paid per share', { text: f?.valid ? `The fair market value in effect is ${f.value} (${f.date}).` : 'No current 409A value is on record. Options should not be granted without one.', label: 'Price in dollars', type: 'number', value: f?.valid ? String(f.value) : '', required: true, requiredMessage: 'Enter a price.', confirmLabel: 'Create draft set' });
  if (price === null) return;
  if (!(+price > 0)) return toast('Enter a price above zero.', 'error');
  const set = promiseDraft(data, raw, { id: uid('draft'), price: +price });
  drafts().push(set); raw.draftId = set.id; save(); go('draft/' + set.id); toast('Draft set created. Approve it, then issue it to the ledger.');
});
function draftSet(id) {
  const s = drafts().find(x => x.id === id); if (!s) return '<p>Draft set not found. <a href="#/issue">Back to Issue equity</a></p>';
  const editable = s.status === 'draft';
  const problems = s.status === 'issued' ? [] : checkDraftSet(data, s);
  const impact = s.rows.length && s.status !== 'issued' ? draftImpact(data, s, today()) : null;
  const opt = s.kind === 'options';
  const poolOpts = data.pools.map(p => `<option value="${p.id}">${esc(p.name)}</option>`).join('');
  const clsOpts = data.classes.map(c => `<option value="${c.id}">${esc(c.name)}</option>`).join('');
  const rowForm = editable ? `<section class="card"><h2>Add a row</h2><form class="grid-form" data-form="dr-row" data-id="${s.id}">
    <label>Stakeholder<select name="holderId" required>${holderOptions()}</select></label>
    ${opt ? `<label>Equity plan<select name="poolId">${poolOpts}</select></label><label>Options<input name="shares" type="number" min="1" required></label><label>Exercise price<input name="strike" type="number" min="0" step="0.0001" required></label>
      <label>Option type<select name="optionType"><option>ISO</option><option>NSO</option></select></label><label>Vesting start<input name="vestStart" type="date" value="${today()}"></label>
      <label>Vesting months<input name="months" type="number" min="1" value="48"></label><label>Cliff months<input name="cliffMonths" type="number" min="0" value="12"></label><label>Vests every (months)<input name="every" type="number" min="1" value="1"></label>`
    : `<label>Share class<select name="classId">${clsOpts}</select></label><label>Shares<input name="shares" type="number" min="1" required></label><label>Price per share<input name="price" type="number" min="0" step="0.0001" required></label>`}
    <button class="btn primary">Add row</button></form></section>` : '';
  return `<div class="head"><h1>${esc(s.name)}</h1><span class="tag ${s.status}">${DRAFT_STATUS[s.status]}</span></div>
  <p class="muted"><a href="#/issue">‹ All draft sets</a> · ${opt ? 'Options' : 'Shares'} · ${s.rows.length} row${s.rows.length === 1 ? '' : 's'}${s.issuedOn ? ' · issued ' + s.issuedOn : ''}</p>
  ${rowForm}
  <section class="card scroll"><h2>Securities in this set</h2><table><thead><tr><th>Stakeholder</th><th>${opt ? 'Plan' : 'Class'}</th><th class="r">Quantity</th><th class="r">${opt ? 'Exercise price' : 'Price'}</th>${opt ? '<th>Vesting</th>' : '<th class="r">Cash paid</th>'}<th></th></tr></thead><tbody>
  ${s.rows.map((r, i) => `<tr><td>${holderName(r.holderId)}</td><td>${esc(opt ? data.pools.find(p => p.id === r.poolId)?.name || '?' : clsName(r.classId))}${r.restricted ? `<div class="muted">vests over ${r.restricted.months} months, ${r.restricted.cliffMonths}-month cliff, from ${esc(r.restricted.vestStart)}</div>` : ''}</td><td class="r">${num(r.shares)}</td><td class="r">${price(opt ? r.strike : r.price)}</td>${opt ? `<td>${r.optionType}, ${r.months} months, ${r.cliffMonths}-month cliff, from ${r.vestStart}</td>` : `<td class="r">${money(r.shares * r.price, 2)}</td>`}<td>${editable ? `<button class="btn ghost small" data-act="dr-delrow" data-id="${s.id}" data-i="${i}" aria-label="Remove row ${i + 1}">Remove</button>` : ''}</td></tr>`).join('') || '<tr><td colspan="6" class="muted">No rows yet.</td></tr>'}
  </tbody></table></section>
  ${s.status !== 'issued' ? `<section class="card"><h2>Checks</h2>${problems.length ? `<ul class="issues">${problems.map(p => `<li class="error"><b>error</b> ${esc(p)}</li>`).join('')}</ul>` : '<p>Everything in this set checks out against authorized shares and plan availability.</p>'}</section>` : ''}
  ${impact ? `<section class="card scroll"><h2>Ownership impact (fully diluted)</h2><table><thead><tr><th>Stakeholder</th><th class="r">Before</th><th class="r">After</th></tr></thead><tbody>${impact.holders.map(h => `<tr><td>${holderName(h.holderId)}</td><td class="r">${pct(h.before)}</td><td class="r">${pct(h.after)}</td></tr>`).join('')}</tbody><tfoot><tr><td>Fully diluted shares</td><td class="r">${num(impact.fdBefore)}</td><td class="r">${num(impact.fdAfter)}</td></tr></tfoot></table></section>` : ''}
  <section class="card row">
    ${editable ? `<button class="btn primary" data-act="dr-approve" data-id="${s.id}" ${problems.length ? 'disabled' : ''}>Approve set</button><button class="btn danger" data-act="dr-delete" data-id="${s.id}">Delete draft</button>` : ''}
    ${s.status === 'approved' ? `<form class="row" data-form="dr-issue" data-id="${s.id}"><label class="asof">Issue date <input name="date" type="date" value="${today()}" required></label>${s.kind === 'options' ? '<label>Override reason <span class="muted">(only if an exercise price is below the fair market value in effect)</span><input name="fmvOverride" autocomplete="off"></label>' : ''}<button class="btn primary" ${problems.length ? 'disabled' : ''}>Issue to ledger</button></form><button class="btn" data-act="dr-reopen" data-id="${s.id}">Reopen for changes</button>` : ''}
    ${s.status === 'issued' ? '<p class="muted">Issued: these entries are now in the <a href="#/ledger">transaction ledger</a>.</p>' : ''}
  </section>`;
}

// Team equity: the employee list shows, per person, what they hold, vested and
// unvested amounts, the final vesting date, next-twelve-months vesting and per-year vesting.
function employees() {
  const st = deriveState(data, ui.asOf);
  const rows = employeeEquity(data, st);
  const base = 'employees'; const y = +ui.asOf.slice(0, 4);
  const rels = [...new Set(rows.map(r => r.relationship))].sort();
  const relNow = query().get('relationship') || '';
  const t = tableQuery(rows, (r, f) => r[f] ?? 0);
  const sum = (k) => rows.reduce((a, r) => a + r[k], 0);
  const pager = `<div class="pager"><span class="muted">${t.total ? `${(t.page - 1) * t.pageSize + 1}–${Math.min(t.total, t.page * t.pageSize)} of ${t.total}` : 'No matches'}</span>
    <a class="btn small ${t.page <= 1 ? 'off' : ''}" href="${withQuery(base, { page: t.page - 1 })}">‹ Prev</a><span>Page ${t.page} of ${t.pages}</span>
    <a class="btn small ${t.page >= t.pages ? 'off' : ''}" href="${withQuery(base, { page: t.page + 1 })}">Next ›</a>
    <label class="asof">Rows <select data-pagesize>${[15, 25, 50, 100].map(n => `<option ${n === t.pageSize ? 'selected' : ''}>${n}</option>`).join('')}</select></label></div>`;
  return `<div class="head"><h1>Team equity</h1>${asOfBar()}</div>
  <p class="muted">Founders, employees, executives, officers and former employees, with what they hold, how much has vested and what vests next. Shares held outright count as vested; options vest on their schedule and stop at termination.</p>
  <div class="kpis">${kpi('People', rows.length)}${kpi('Equity outstanding', num(sum('outstanding')))}${kpi('Unvested', num(sum('unvested')))}${kpi('Vesting next 12 months', num(sum('ntm')))}</div>
  <form class="row searchbar" data-form="ctsearch"><input name="search" type="search" placeholder="Search people" value="${esc(t.search)}" aria-label="Search people"><button class="btn">Search</button><label class="asof">Filter <select data-relfilter aria-label="Filter by relationship"><option value="">Everyone</option>${rels.map(r => `<option value="${esc(r)}" ${r === relNow ? 'selected' : ''}>${esc(r)}</option>`).join('')}</select></label></form>
  <section class="card scroll"><table><thead><tr>${sortHead(base, 'name', 'Name', t.ordering, '')}<th>Employee ID</th><th>Email</th>${sortHead(base, 'relationship', 'Relationship', t.ordering, '')}<th>Security type</th>${sortHead(base, 'title', 'Job title', t.ordering, '')}${sortHead(base, 'outstanding', 'Equity outstanding', t.ordering)}${sortHead(base, 'vested', 'Vested', t.ordering)}${sortHead(base, 'finalVestingDate', 'Final vesting date', t.ordering, '')}${sortHead(base, 'unvested', 'Unvested', t.ordering)}${sortHead(base, 'ntm', 'Vesting next 12 months', t.ordering)}<th class="r">Vested in ${y - 1}</th><th class="r">Vesting in ${y}</th><th class="r">Vesting in ${y + 1}</th></tr></thead><tbody>
  ${t.list.map(r => `<tr><td><a href="#/stakeholder/${r.holderId}">${esc(r.name)}</a></td><td>${esc(r.employeeId) || '—'}</td><td>${esc(r.email) || '—'}</td><td>${esc(r.relationship)}</td><td>${esc(r.securityTypes) || '—'}</td><td>${esc(r.title) || '—'}</td><td class="r">${num(r.outstanding)}</td><td class="r">${num(r.vested)}</td><td>${r.finalVestingDate || '—'}</td><td class="r">${num(r.unvested)}</td><td class="r">${num(r.ntm)}</td><td class="r">${num(r.lastYear)}</td><td class="r">${num(r.thisYear)}</td><td class="r">${num(r.nextYear)}</td></tr>`).join('') || '<tr><td colspan="14" class="muted">No team members yet. Add stakeholders with a founder, employee, executive or officer relationship.</td></tr>'}
  </tbody></table>${pager}</section>`;
}

// Stakeholders: search, sort and page the list; select rows for bulk changes;
// an access status per person; a review queue for likely duplicates and missing tax details.
const RELATIONSHIPS = ['founder', 'employee', 'international employee', 'executive', 'officer', 'ex-employee', 'advisor', 'investor', 'consultant', 'board member'];
function pagerHtml(base, t, sizes = [10, 25, 50, 100]) {
  return `<div class="pager"><span class="muted">${t.total ? `${(t.page - 1) * t.pageSize + 1}–${Math.min(t.total, t.page * t.pageSize)} of ${t.total}` : 'No matches'}</span>
    <a class="btn small ${t.page <= 1 ? 'off' : ''}" href="${withQuery(base, { page: t.page - 1 })}">‹ Prev</a><span>Page ${t.page} of ${t.pages}</span>
    <a class="btn small ${t.page >= t.pages ? 'off' : ''}" href="${withQuery(base, { page: t.page + 1 })}">Next ›</a>
    <label class="asof">Rows <select data-pagesize>${sizes.map(n => `<option ${n === t.pageSize ? 'selected' : ''}>${n}</option>`).join('')}</select></label></div>`;
}
function stakeholderFields(s = {}) {
  return `<label>Name<input name="name" required value="${esc(s.name)}"></label><label>Email<input name="email" type="email" value="${esc(s.email)}"></label>
    <label>Type<select name="type">${['individual', 'entity'].map(x => `<option value="${x}" ${s.type === x ? 'selected' : ''}>${x === 'entity' ? 'Entity' : 'Individual'}</option>`).join('')}</select></label>
    <label>Relationship<select name="relationship">${RELATIONSHIPS.map(r => `<option ${s.relationship === r ? 'selected' : ''}>${r}</option>`).join('')}</select></label>
    <label>Job title<input name="title" value="${esc(s.title)}"></label><label>Employee ID<input name="employeeId" value="${esc(s.employeeId)}"></label>
    <label>Cost center<input name="costCenter" value="${esc(s.costCenter)}"></label><label>Mailing address<input name="address" value="${esc(s.address)}"></label>`;
}
function stakeholders() {
  const st = deriveState(data, ui.asOf); const ct = capTable(data, st);
  const base = 'stakeholders';
  const rows = data.stakeholders.map(s => { const r = ct.rows.find(x => x.holderId === s.id) || { shares: 0, options: 0, pctFD: 0 }; return { s, shares: r.shares, options: r.options, pctFD: r.pctFD, access: accessStatus(data, st, s) }; });
  const t = tableQuery(rows, (r, f) => f === 'access' ? r.access.label : ['name', 'email', 'relationship', 'costCenter'].includes(f) ? (r.s[f] || '') : (r[f] ?? 0));
  const review = stakeholderReview(data, st);
  const rels = [...new Set(data.stakeholders.map(s => s.relationship))].sort();
  const relNow = query().get('relationship') || '';
  const nm = (id) => esc(data.stakeholders.find(s => s.id === id)?.name);
  return `<div class="head"><h1>Stakeholders</h1><div class="row"><button class="btn" data-act="sh-csv">Download list (CSV)</button></div></div>
  ${splitView('stakeholders', `${review.length ? `<details class="card health warn" open><summary>Review: ${review.length} item${review.length === 1 ? '' : 's'} need attention</summary><ul class="issues">${review.map(i => `<li class="warning"><b>${i.kind === 'duplicate' ? 'duplicate' : 'missing'}</b> ${esc(i.reason)}: ${i.ids.map(id => `<a href="#/stakeholder/${id}">${nm(id)}</a>`).join(', ')}
    ${i.kind === 'duplicate' ? i.ids.slice(1).map(id => ` <button class="btn small" data-act="sh-merge" data-keep="${i.ids[0]}" data-drop="${id}">Merge ${nm(id)} into ${nm(i.ids[0])}</button>`).join('') : ''}</li>`).join('')}</ul>
    <p class="muted">Merging moves every certificate, grant, SAFE and draft row to the record you keep and fills in its blank details.</p></details>` : ''}
  <details class="card" ${data.stakeholders.length ? '' : 'open'}><summary>Add a stakeholder</summary><form class="grid-form" data-form="stakeholder">${stakeholderFields({ type: 'individual', relationship: 'employee' })}<button class="btn primary">Add</button></form></details>
  <form class="row searchbar" data-form="ctsearch"><input name="search" type="search" placeholder="Search stakeholders" value="${esc(t.search)}" aria-label="Search stakeholders"><button class="btn">Search</button><label class="asof">Filter <select data-relfilter aria-label="Filter by relationship"><option value="">All relationships</option>${rels.map(r => `<option value="${esc(r)}" ${r === relNow ? 'selected' : ''}>${esc(r)}</option>`).join('')}</select></label></form>
  <form class="card" data-form="sh-bulk"><div class="row"><label class="asof">With selected <select name="action" aria-label="Bulk action"><option value="relationship">Set relationship to…</option><option value="costCenter">Set cost center to…</option><option value="invite">Mark as invited</option><option value="delete">Delete (only records with no holdings or history)</option></select></label>
    <label class="asof"><span class="sr">Value</span><input name="value" placeholder="New value" list="rel-list" aria-label="New value"></label><datalist id="rel-list">${RELATIONSHIPS.map(r => `<option value="${r}">`).join('')}</datalist><button class="btn">Apply</button></div>
  <div class="scroll"><table><thead><tr><th class="exp"><input type="checkbox" data-selectall aria-label="Select all on this page"></th>${sortHead(base, 'name', 'Name', t.ordering, '')}${sortHead(base, 'email', 'Email', t.ordering, '')}${sortHead(base, 'relationship', 'Relationship', t.ordering, '')}${sortHead(base, 'costCenter', 'Cost center', t.ordering, '')}${sortHead(base, 'access', 'Access', t.ordering, '')}${sortHead(base, 'shares', 'Shares', t.ordering)}${sortHead(base, 'options', 'Options', t.ordering)}${sortHead(base, 'pctFD', '% fully diluted', t.ordering)}</tr></thead><tbody>
  ${t.list.map(r => `<tr${selAttrs(r.s.id)}><td class="exp"><input type="checkbox" name="ids" value="${r.s.id}" aria-label="Select ${esc(r.s.name)}"></td><td><a href="#/stakeholder/${r.s.id}">${esc(r.s.name)}</a></td><td>${esc(r.s.email) || '—'}</td><td>${esc(r.s.relationship)}</td><td>${esc(r.s.costCenter) || '—'}</td><td><span class="tag ${r.access.code === 'invited' ? 'issued' : r.access.code === 'ready' ? 'approved' : 'draft'}">${esc(r.access.label)}</span></td><td class="r">${num(r.shares)}</td><td class="r">${num(r.options)}</td><td class="r">${pct(r.pctFD)}</td></tr>`).join('') || '<tr><td colspan="9" class="muted">No stakeholders match.</td></tr>'}
  </tbody></table></div>${pagerHtml(base, t)}</form>
  <p class="muted">Access shows whether a person could be given a holder login: they need an email and something to see. This app records invitations; it doesn't send email.</p>`)}`;
}

function stakeholder(id) {
  const s = data.stakeholders.find(x => x.id === id); if (!s) return '<p>Not found. <a href="#/stakeholders">All stakeholders</a></p>';
  const st = deriveState(data, ui.asOf);
  const certs = st.certs.filter(c => c.holderId === id), grants = st.grants.filter(g => g.holderId === id), safes = st.safes.filter(x => x.holderId === id);
  const lastPref = [...data.classes].filter(c => c.kind === 'preferred').sort((a, b) => (b.seniority || 0) - (a.seniority || 0))[0];
  const refPrice = lastPref ? lastPref.issuePrice : 0;
  const value = certs.reduce((a, c) => a + c.shares * refPrice, 0) + grants.reduce((a, g) => a + g.vested * Math.max(0, refPrice - g.strike), 0);
  const refs = stakeholderRefs(data, id); const access = accessStatus(data, st, s);
  const docBtns = (kind, list) => list.map(x => `<button class="btn small" data-act="doc" data-kind="${kind}" data-id="${x.id}">${esc(x.label)}</button>`).join(' ');
  return `<div class="head"><h1>${esc(s.name)}</h1>${asOfBar()}</div><p class="muted"><a href="#/stakeholders">‹ All stakeholders</a> · ${esc(s.relationship)} · ${esc(s.type)}${s.title ? ' · ' + esc(s.title) : ''}${s.email ? ' · ' + esc(s.email) : ''} · <span class="tag">${esc(access.label)}</span></p>
  <div class="kpis">${kpi('Shares held', num(certs.reduce((a, c) => a + c.shares, 0)))}${kpi('Options vested', num(grants.reduce((a, g) => a + g.vested, 0)))}${kpi('Options unvested', num(grants.reduce((a, g) => a + g.outstanding - Math.max(0, g.vested - g.exercised), 0)))}${kpi('Value at last preferred price', money(value))}</div>
  <section class="card"><h2>Share certificates</h2>${certTable(certs)}</section>
  <section class="card"><h2>Option grants</h2>${grantTable(grants)}</section>
  ${safes.length ? `<section class="card"><h2>SAFEs &amp; notes</h2>${safeTable(safes)}</section>` : ''}
  ${promisedEquity(data, today()).filter(p => p.holderId === id && isOpenPromise(p)).map(p => `<section class="card"><h2>Equity in waiting</h2><p>${waitWhat(p)} promised on ${esc(p.agreedOn)}, <b>not issued</b>. ${p.status === 'waiting' ? `The waiting period ends on ${esc(p.eligibleOn)}.` : p.status === 'ready' ? 'The waiting period is over.' : 'A draft set is open.'} <a href="#/waiting">Manage</a></p></section>`).join('')}
  ${certs.length + grants.length + safes.length ? `<section class="card"><h2>Documents</h2><div class="row">${docBtns('cert', certs)} ${docBtns('grant', grants)} ${docBtns('safe', safes)}</div><p class="muted">Each opens a printable copy in a new tab.</p></section>` : ''}
  <details class="card"><summary>Edit details</summary><form class="grid-form" data-form="sh-edit" data-id="${s.id}">${stakeholderFields(s)}<button class="btn primary">Save</button></form></details>
  <details class="card"><summary>Access, merge and delete</summary>
    <div class="stack">${access.code === 'ready' || access.code === 'invited' ? `<div class="row"><button class="btn" data-act="sh-invite" data-id="${s.id}">${access.code === 'invited' ? 'Mark invited again today' : 'Mark as invited'}</button><span class="muted">Records the date you sent them their holder invitation.</span></div>` : ''}
    ${data.stakeholders.length > 1 ? `<form class="row" data-form="sh-mergeinto" data-id="${s.id}"><label class="asof">Merge this record into <select name="keepId" required><option value="">Choose…</option>${data.stakeholders.filter(x => x.id !== s.id).map(x => `<option value="${x.id}">${esc(x.name)}</option>`).join('')}</select></label><button class="btn">Merge</button></form>` : ''}
    ${refs ? `<p class="muted">This record appears in ${refs} ledger or draft entr${refs === 1 ? 'y' : 'ies'}, so it can't be deleted; merge it into another record instead.</p>` : `<div><button class="btn danger" data-act="sh-del" data-id="${s.id}">Delete stakeholder</button></div>`}</div></details>`;
}

// Vesting terms of restricted stock in words, with what acceleration did and what is being held.
function certVesting(c) {
  if (!c.restricted) return '<span class="muted">—</span>';
  const r = c.restricted, left = r.terminatedOn ? ` · left ${esc(r.terminatedOn)}${r.terminationReason && r.terminationReason !== 'other' ? ' (' + esc(TERMINATION_REASONS[r.terminationReason] || r.terminationReason).toLowerCase() + ')' : ''}` : '';
  return `${num(c.vested)} of ${num(c.shares)} vested<div class="muted">${r.months} months${r.cliffMonths ? `, ${r.cliffMonths}-month cliff` : ''}${left}</div><div class="muted">${esc(describeAcceleration(r))}</div>${c.accelerated ? `<div class="note">${num(c.accelerated)} vested early on ${esc(c.accelDate || '')} (${{ single_trigger: 'single trigger', double_trigger: 'double trigger', not_assumed: 'buyer did not take over the shares' }[c.accelReason] || 'acceleration'}).</div>` : ''}${c.pendingUntil ? `<div class="note">The unvested shares cannot be repurchased until ${esc(c.pendingUntil)}: if the company is sold before then they vest.</div>` : ''}`;
}
function certTable(certs) {
  if (!certs.length) return '<p class="muted">None.</p>';
  return `<div class="scroll"><table><thead><tr><th>Certificate</th><th>Holder</th><th>Class</th><th class="r">Shares</th><th class="r">Price</th><th class="r">Cost</th><th>Issued</th><th>Source</th><th>Vesting</th><th></th></tr></thead><tbody>
  ${certs.map(c => `<tr><td>${esc(c.label)}</td><td>${holderName(c.holderId)}</td><td>${clsName(c.classId)}</td><td class="r">${num(c.shares)}</td><td class="r">${price(c.price)}</td><td class="r">${money(c.shares * c.price, 2)}</td><td>${c.date}</td><td>${esc(c.source)}</td><td>${certVesting(c)}</td><td><button class="btn small" data-act="transfer" data-id="${c.id}">Transfer</button> ${c.restricted && c.unvested > 0 ? `<button class="btn small" data-act="sec-repurchase" data-id="${c.id}">Repurchase</button> ` : ''}${c.restricted && effectiveLedger(data).some(e => e.id === c.id && e.type === 'issue') ? `<button class="btn small" data-act="sec-vesting" data-id="${c.id}">Vesting terms</button> ` : ''}${c.restricted && !c.restricted.terminatedOn ? `<button class="btn small" data-act="sec-depart" data-id="${c.id}">Record departure</button> ` : ''}<button class="btn small danger" data-act="cancelcert" data-id="${c.id}">Cancel</button></td></tr>`).join('')}</tbody></table></div>`;
}

function certificates() {
  const st = deriveState(data, ui.asOf);
  return `<div class="head"><h1>Share certificates</h1>${asOfBar()}</div>
  <details class="card"><summary>Issue shares</summary><form class="grid-form" data-form="issue">
    <label>Stakeholder<select name="holderId" required>${holderOptions()}</select></label>
    <label>Share class<select name="classId">${data.classes.map(c => `<option value="${c.id}">${esc(c.name)}</option>`).join('')}</select></label>
    <label>Shares<input name="shares" type="number" min="1" required></label>
    <label>Price per share<input name="price" type="number" step="any" min="0" value="0.0001"></label>
    <label>Issue date<input name="date" type="date" value="${today()}" required></label>
    <label>Vesting months <span class="muted">(0: fully vested; otherwise restricted stock the company can buy back until it vests)</span><input name="vestMonths" type="number" min="0" value="0"></label>
    <label>Cliff months<input name="vestCliff" type="number" min="0" value="0"></label>
    ${accelInputs()}
    <button class="btn primary">Issue</button></form><p class="error" id="formerr"></p></details>
  <section class="card">${certTable(st.certs)}</section>`;
}

const AWARD_NOUN = { ISO: 'options', NSO: 'options', RSU: 'units', RSA: 'shares', SAR: 'units', WARRANT: 'warrants' };
function grantTable(grants) {
  if (!grants.length) return '<p class="muted">None.</p>';
  return `<div class="scroll"><table><thead><tr><th>Grant</th><th>Holder</th><th>Type</th><th class="r">Granted</th><th class="r">Strike</th><th class="r">Vested</th><th class="r">Exercised or settled</th><th class="r">Exercisable</th><th class="r">Cancelled</th><th>Status</th></tr></thead><tbody>
  ${grants.map(g => `<tr><td><a href="#/grant/${g.id}">${esc(g.label)}</a></td><td>${holderName(g.holderId)}</td><td>${esc(g.awardType || g.optionType)}</td><td class="r">${num(g.shares)}</td><td class="r">${price(g.strike)}</td><td class="r"><span class="share" title="${g.shares ? Math.round(g.vested / g.shares * 100) : 0}% vested"><i style="--w:${g.shares ? Math.min(100, g.vested / g.shares * 100).toFixed(1) : 0}%"></i>${num(g.vested)}</span></td><td class="r">${num(g.exercised)}</td><td class="r">${num(g.exercisable)}</td><td class="r">${num(g.cancelled)}</td><td>${g.expired ? 'Expired ' + esc(g.expiresOn) : g.terminatedOn ? 'Terminated ' + g.terminatedOn : g.vested >= g.shares ? 'Fully vested' : 'Vesting'}</td></tr>`).join('')}</tbody></table></div>`;
}

function vestingTemplateCard() {
  const list = vestingTemplates(data);
  return `<section class="card scroll"><h2>Vesting templates</h2>
  <p class="muted">Save the vesting terms you use again and again. Pick one in the grant form to fill in the months, cliff and how often units vest. The grant keeps its own copy, so changing a template never changes grants already made.</p>
  <table><thead><tr><th>Name</th><th class="r">Months</th><th class="r">Cliff months</th><th class="r">Vests every (months)</th><th>Acceleration</th><th></th></tr></thead><tbody>
  ${list.map(t => `<tr><td>${esc(t.name)}</td><td class="r">${num(t.months)}</td><td class="r">${num(t.cliffMonths)}</td><td class="r">${num(t.every)}</td><td>${esc(ACCELERATION[t.acceleration] || ACCELERATION.none)}</td><td><button class="btn ghost small" data-act="vt-del" data-id="${esc(t.id)}">Remove</button></td></tr>`).join('') || '<tr><td colspan="6" class="muted">No templates yet.</td></tr>'}</tbody></table>
  <form class="grid-form" data-form="vt-add"><label>Name<input name="name" required placeholder="e.g. 3 years, 6-month cliff"></label><label>Vesting months<input name="months" type="number" min="1" value="36"></label><label>Cliff months<input name="cliffMonths" type="number" min="0" value="6"></label><label>Vests every (months)<input name="every" type="number" min="1" value="1"></label>
  <label>Acceleration<select name="acceleration">${Object.entries(ACCELERATION).map(([k, l]) => `<option value="${k}">${esc(l)}</option>`).join('')}</select></label><button class="btn">Add template</button></form><p class="error" id="vterr"></p></section>`;
}

function grants() {
  const st = deriveState(data, ui.asOf);
  const next = 'ES-' + (data.ledger.filter(t => t.type === 'grant').length + 1);
  const tpls = vestingTemplates(data);
  return `<div class="head"><h1>Grants &amp; awards</h1>${asOfBar()}</div>
  <div class="kpis">${st.pools.map(p => kpi(esc(p.name) + ' available', num(p.available))).join('')}</div>
  <details class="card"><summary>Grant an award</summary><form class="grid-form" data-form="grant">
    <label>Grant ID<input name="label" value="${next}" required></label>
    <label>Stakeholder<select name="holderId" required>${holderOptions()}</select></label>
    <label>Type<select name="awardType"><option value="ISO">Incentive stock options (ISO)</option><option value="NSO">Non-qualified stock options (NSO)</option><option value="RSU">Restricted stock units (RSU)</option><option value="RSA">Restricted stock award (RSA)</option><option value="SAR">Stock appreciation rights (SAR)</option><option value="WARRANT">Warrant</option></select></label>
    <label>Plan <span class="muted">(not needed for warrants)</span><select name="poolId">${data.pools.map(p => `<option value="${p.id}">${esc(p.name)}</option>`).join('')}<option value="">No plan</option></select></label>
    <label>Share class <span class="muted">(warrants only)</span><select name="classId">${data.classes.map(c => `<option value="${c.id}">${esc(c.name)}</option>`).join('')}</select></label>
    <label>Quantity<input name="shares" type="number" min="1" required></label>
    <label>Price <span class="muted">(exercise, base or purchase price; 0 for RSUs)</span><input name="strike" type="number" step="any" min="0" value="0"></label>
    <label>Grant date<input name="date" type="date" value="${today()}"></label>
    <label>Vesting template<select name="vestingTemplateId" data-vt-pick><option value="">Custom</option>${tpls.map(t => `<option value="${esc(t.id)}">${esc(t.name)}</option>`).join('')}</select></label>
    <label>Vesting start<input name="vestStart" type="date" value="${today()}"></label>
    <label>Vesting months<input name="months" type="number" value="48" min="0"></label>
    <label>Cliff months<input name="cliffMonths" type="number" value="12" min="0"></label>
    <label>Vest every (months)<input name="every" type="number" value="1" min="1"></label>
    <label>Acceleration<select name="acceleration">${Object.entries(ACCELERATION).map(([k, l]) => `<option value="${k}">${esc(l)}</option>`).join('')}</select></label>
    <label>Accelerated share <span class="muted">(% of unvested, if acceleration applies)</span><input name="accelPct" type="number" min="1" max="100" value="100"></label>
    <label>Double-trigger window <span class="muted">(months after a sale)</span><input name="doubleTriggerWindowMonths" type="number" min="0" value="12"></label>
    <label>Protection before a sale <span class="muted">(months)</span><input name="preWindowMonths" type="number" min="0" value="3"></label>
    <label class="check"><input type="checkbox" name="accelIfNotAssumed"> Fully vests if the buyer doesn't take over the award</label>
    <label>Expiry date <span class="muted">(optional; warrants and short-term awards)</span><input name="expiresOn" type="date"></label>
    <label>SARs are paid in<select name="settleIn"><option value="cash">Cash</option><option value="shares">Shares (net of the base price)</option></select></label>
    <label class="check"><input type="checkbox" name="noVesting"> Fully vested at grant (no vesting schedule)</label>
    <label>Override reason <span class="muted">(only if the price is below the fair market value in effect on the grant date, or none is in effect; saved on the grant)</span><input name="fmvOverride" autocomplete="off" placeholder="Leave blank unless the check blocks the grant"></label>
    <p class="muted">${(() => { const f = fmvAt(data, today()); return f ? `Fair market value in effect today: <b>${price(f.value)}</b> (${esc(fmvTypeLabel(f))}${f.valid ? '' : '; out of date, see <a href="#/valuation">Valuation</a>'}).` : 'No fair market value is recorded yet: <a href="#/valuation">prepare an estimate</a> or record an appraiser\'s value.'; })()} Options and SARs can't be granted below it without a typed reason.</p>
    <button class="btn primary">Grant</button></form><p class="error" id="formerr"></p>
    <p class="muted">RSUs turn into shares when you settle vested units. RSAs are issued as shares straight away and unvested shares can be bought back. SARs pay the gain over the base price. Warrants can go to anyone, don't need a plan and can expire. Manage all of them on <a href="#/manage">Manage equity</a>.</p></details>
  <section class="card">${grantTable(st.grants)}</section>
  ${vestingTemplateCard()}`;
}

let portalLoaded = null, portalLoading = false;
async function reloadPortal() {
  portalLoading = true;
  try { portalLoaded = await loadPortalAdmin(); } catch (e) { portalLoaded = { error: e.message }; }
  portalLoading = false;
  if (/^#\/(portal|documents)/.test(location.hash)) render();
}
// Files sent in through the holder portal, on the Documents page. Owners and admins of a server company only.
function uploadInbox() {
  if (!serverMode() || !storeCanWrite()) return '';
  if (!portalLoaded && !portalLoading) reloadPortal();
  return uploadInboxHtml(portalLoaded);
}
function portalView() {
  if (!portalLoaded && !portalLoading) reloadPortal();
  const msg = ui.portalMsg; ui.portalMsg = '';
  return `<div class="head"><h1>Holder portal</h1></div>
  <p class="muted">Holders sign in to their own page and see only their own holdings, documents to sign and tasks. Publish refreshes what they see.</p>
  ${msg ? `<p class="card" role="status">${esc(msg)}</p>` : ''}
  ${waitingUploads(portalLoaded).length ? `<p class="card"><a href="#/documents">${waitingUploads(portalLoaded).length} document${waitingUploads(portalLoaded).length === 1 ? '' : 's'} to review</a></p>` : ''}
  ${portalAdminHtml(data, portalLoaded || {}, { asOf: ui.asOf })}`;
}
const salePrev = { cocDate: '', acquirerAssumes: true, terminations: [] };
function saleView() {
  const st = deriveState(data, ui.asOf); const done = st.changesOfControl || [];
  const pv = salePrev.cocDate ? accelerationPreview(data, st, salePrev) : null;
  const holders = data.stakeholders.filter(h => st.grants.some(g => g.holderId === h.id) || st.certs.some(c => c.holderId === h.id && c.restricted));
  return `<div class="head"><h1>Sale of the company</h1>${asOfBar()}</div>
  <p class="muted">Acceleration on each award: <b>single trigger</b> vests it when the company is sold; <b>double trigger</b> vests it only if the holder is also let go without cause, or leaves for good reason, close to the sale. Preview a sale first, then record it when it closes.</p>
  <section class="card"><h2>Preview a sale</h2><form class="grid-form" data-form="sale-preview">
    <label>Sale date<input name="cocDate" type="date" value="${esc(salePrev.cocDate || ui.asOf)}" required></label>
    <label class="check"><input type="checkbox" name="assumes" ${salePrev.acquirerAssumes ? 'checked' : ''}> Buyer takes over the awards</label>
    <label>Also end service for<select name="holderId"><option value="">Nobody</option>${holders.map(h => `<option value="${h.id}">${esc(h.name)}</option>`).join('')}</select></label>
    <label>On<input name="tDate" type="date"></label>
    <label>Reason<select name="reason">${Object.entries(TERMINATION_REASONS).map(([r, l]) => `<option value="${r}">${esc(l)}</option>`).join('')}</select></label>
    <button class="btn primary">Preview</button></form>
  ${salePrev.terminations.length ? `<p class="muted">Terminations in this preview: ${salePrev.terminations.map(t => `${holderName(t.holderId)} on ${esc(t.date)} (${esc(t.reason.replace('_', ' '))})`).join('; ')} <button class="btn ghost small" data-act="sale-clear">Clear</button></p>` : ''}
  ${pv ? (pv.rows.length ? `<div class="scroll"><table><thead><tr><th>Holder</th><th>Award</th><th>Terms</th><th class="r">Vested before</th><th class="r">Vested after</th><th class="r">Accelerated</th><th class="r">Still unvested</th><th>Held until</th></tr></thead><tbody>${pv.rows.map(r => `<tr><td>${holderName(r.holderId)}</td><td>${esc(r.label)}</td><td>${esc(ACCELERATION[r.acceleration] || r.acceleration || 'None')}</td><td class="r">${num(r.vestedBefore)}</td><td class="r">${num(r.vestedAfter)}</td><td class="r">${num(r.accelerated)}</td><td class="r">${num(r.unvestedAfter)}</td><td>${esc(r.pendingUntil || '')}</td></tr>`).join('')}</tbody></table></div><p><b>${num(pv.totalAccelerated)}</b> shares and units would vest early.</p>` : '<p class="muted">No awards would be affected.</p>') : ''}</section>
  <section class="card"><h2>Record a sale</h2>${done.length ? `<p class="muted">Recorded: ${done.map(c => `${esc(c.date)}${c.note ? ' · ' + esc(c.note) : ''}`).join('; ')}</p>` : ''}
  <form class="grid-form" data-form="coc"><label>Closing date<input name="date" type="date" value="${ui.asOf}" required></label><label>Note<input name="note" placeholder="e.g. merger with Buyer, Inc."></label><label class="check"><input type="checkbox" name="assumes" checked> Buyer takes over the awards</label><button class="btn danger">Record sale</button></form></section>`;
}
function grant(id) {
  const st = deriveState(data, ui.asOf);
  const g = st.grants.find(x => x.id === id); if (!g) return '<p>Not found.</p>';
  const sched = vestingSchedule(g, st.changesOfControl);
  const t = g.awardType, rsu = t === 'RSU', sar = t === 'SAR';
  const f = fmvAt(data, ui.asOf);
  const terms = g.months ? `${g.months} months, ${g.cliffMonths}-month cliff${g.acceleration && g.acceleration !== 'none' ? ', ' + (ACCELERATION[g.acceleration] || '').toLowerCase() : ''}` : 'fully vested';
  const doneLabel = rsu ? 'Settled' : sar ? 'Paid out' : 'Exercised';
  return `<div class="head"><h1>Grant ${esc(g.label)}</h1>${asOfBar()}</div><p class="muted">${holderName(g.holderId)} · ${esc(AWARD_LABELS[t])} · ${num(g.shares)} ${AWARD_NOUN[t]}${rsu ? '' : ' at ' + price(g.strike)} · ${terms}${g.expiresOn ? ' · expires ' + esc(g.expiresOn) : ''}</p>
  ${g.accelerated ? `<p class="note">${num(g.accelerated)} ${AWARD_NOUN[t]} vested early on ${esc(g.accelDate || '')} (${{ single_trigger: 'single trigger: sale of the company', double_trigger: 'double trigger: sale plus qualifying termination', not_assumed: 'buyer did not take over the award' }[g.accelReason] || 'acceleration'}).</p>` : ''}${g.pendingUntil ? `<p class="note">Unvested ${AWARD_NOUN[t]} are held until ${esc(g.pendingUntil)}: they vest if the company is sold before then, otherwise they return to the plan.</p>` : ''}
  <div class="kpis">${kpi('Vested', num(g.vested))}${kpi(doneLabel, num(g.exercised))}${kpi(rsu ? 'Ready to settle' : 'Exercisable now', num(g.exercisable))}${rsu ? kpi('Given up', num(g.forfeited)) : sar ? kpi('Paid in cash', money(g.cashPaid, 2)) : kpi('Cost to exercise all', money(g.exercisable * g.strike, 2))}</div>
  <div class="grid2"><section class="card"><h2>${rsu ? 'Settle into shares' : sar ? 'Exercise and pay out' : 'Exercise'}</h2>
  ${rsu ? `<form class="stack" data-form="settle" data-id="${g.id}"><p class="muted">Vested units turn into shares at no cost to the holder.</p><label>Units to settle<input name="shares" type="number" min="1" max="${g.exercisable}" value="${g.exercisable}"></label><label>Date<input name="date" type="date" value="${ui.asOf}"></label><button class="btn primary" ${g.exercisable ? '' : 'disabled'}>Settle</button></form>`
    : `<form class="stack" data-form="exercise" data-id="${g.id}"><label>${sar ? 'Units to pay out' : 'Options to exercise'}<input name="shares" type="number" min="1" max="${g.exercisable}" value="${g.exercisable}"></label><label>Date<input name="date" type="date" value="${ui.asOf}"></label>
    ${sar ? `<label>Value per share <span class="muted">(blank uses the 409A value${f ? ', ' + price(f.value) : ''})</span><input name="fmv" type="number" step="any" min="0"></label><label>Paid in<select name="settleIn"><option value="cash" ${g.settleIn !== 'shares' ? 'selected' : ''}>Cash</option><option value="shares" ${g.settleIn === 'shares' ? 'selected' : ''}>Shares (net of the base price)</option></select></label><p class="muted">The holder gets the gain over the ${price(g.strike)} base price. Paid in shares, that is units × gain ÷ value, rounded down.</p>` : ''}
    <button class="btn primary" ${g.exercisable ? '' : 'disabled'}>${sar ? 'Pay out' : 'Exercise'}</button></form>`}
  <h2>Give up units</h2><form class="stack" data-form="forfeit" data-id="${g.id}"><p class="muted">The holder surrenders units they haven't exercised. They go back to the plan, unvested ones first.</p><label>Units<input name="shares" type="number" min="1" max="${g.outstanding}" value="${g.outstanding}"></label><label>Date<input name="date" type="date" value="${ui.asOf}"></label><label>Reason<input name="reason" placeholder="optional"></label><button class="btn danger" ${g.outstanding > 0 ? '' : 'disabled'}>Give up</button></form>
  ${t === 'WARRANT' ? '' : `<h2>Terminate service</h2><form class="stack" data-form="terminate" data-id="${g.id}"><p class="muted">Unvested units return to the plan; vested ones stay exercisable.${g.acceleration === 'double' ? ' This award has double-trigger acceleration: a termination without cause or for good reason near a sale vests it early, and before any sale the unvested units are held for the protection period.' : ''}</p><label>Termination date<input name="date" type="date" value="${ui.asOf}"></label><label>Reason<select name="reason">${Object.entries(TERMINATION_REASONS).map(([r, l]) => `<option value="${r}" ${r === 'other' ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select></label><button class="btn danger" ${g.terminatedOn ? 'disabled' : ''}>Terminate</button></form>`}</section>
  ${holderSignatures(g.holderId, st.safes)}
  <section class="card"><h2>Vesting schedule</h2>${sched.length ? `<div class="scroll tall"><table><thead><tr><th>Date</th><th class="r">Vests</th><th class="r">Cumulative</th></tr></thead><tbody>${sched.map(r => `<tr class="${r.date <= ui.asOf ? 'past' : ''}"><td>${r.date}</td><td class="r">${num(r.shares)}</td><td class="r">${num(r.cumulative)}</td></tr>`).join('')}</tbody></table></div>` : '<p class="muted">No vesting schedule: fully vested.</p>'}</section></div>`;
}

// ---------------- Manage equity: every security in one table ----------------
// Tabs by security type, a text filter, a column chooser (the choice is kept in data.securityColumns)
// and the actions that apply to each row. Two more tabs list what has been given up and the 83(b) tracker.
const SEC_NUM = ['quantity', 'vested', 'outstanding', 'price', 'value'];
function secCell(k, r) {
  if (r.kind === 'safe' && ['quantity', 'vested', 'outstanding', 'price'].includes(k)) return '—';
  switch (k) {
    case 'label': return r.kind === 'grant' ? `<a href="#/grant/${r.id}">${esc(r.label)}</a>` : esc(r.label);
    case 'holder': return `<a href="#/stakeholder/${r.holderId}">${esc(r.holder)}</a>`;
    case 'quantity': case 'vested': case 'outstanding': return num(r[k]);
    case 'price': return price(r.price);
    case 'value': return money(r.value, 2);
    default: return esc(r[k]) || '—';
  }
}
function manage() {
  const q = query(); const tab = SEC_TABS.some(t => t[0] === q.get('tab')) ? q.get('tab') : 'all'; const text = q.get('q') || '';
  const st = deriveState(data, ui.asOf);
  const rows = securityRows(data, st);
  const href = (t) => '#/manage?' + new URLSearchParams({ tab: t, ...(text && !['forfeited', '83b'].includes(t) ? { q: text } : {}) }).toString();
  const count = (t) => t === 'forfeited' ? st.forfeits.length + st.repurchases.length : t === '83b' ? elections83b(data, st).filter(r => r.status === 'due' || r.status === 'missed').length : filterSecurities(rows, { tab: t }).length;
  const chosen = new Set((data.securityColumns && data.securityColumns.length ? data.securityColumns : DEFAULT_SEC_COLUMNS));
  const cols = SEC_COLUMNS.filter(c => chosen.has(c[0]));
  let body;
  if (tab === 'forfeited') body = givenUpPanel(st);
  else if (tab === '83b') body = elections83bPanel(st);
  else {
    const list = filterSecurities(rows, { tab, q: text });
    body = `<form class="row searchbar" data-form="secsearch"><input type="hidden" name="tab" value="${esc(tab)}"><input name="q" type="search" placeholder="Filter by holder, ID, type or status" value="${esc(text)}" aria-label="Filter securities"><button class="btn">Filter</button>${text ? `<a class="btn ghost" href="${href(tab)}">Clear</a>` : ''}
      <details class="pop"><summary class="btn">Columns (${cols.length} of ${SEC_COLUMNS.length})</summary><div class="pop-body">${SEC_COLUMNS.map(([k, l]) => `<label class="check"><input type="checkbox" data-seccol="${k}" ${chosen.has(k) ? 'checked' : ''}> ${esc(l)}</label>`).join('')}<button type="button" class="btn ghost small" data-act="sec-cols-reset">Reset columns</button></div></details></form>
    <section class="card scroll"><table><thead><tr>${cols.map(([k, l]) => `<th class="${SEC_NUM.includes(k) ? 'r' : ''}">${esc(l)}</th>`).join('')}<th>Actions</th></tr></thead><tbody>
    ${list.map(r => `<tr>${cols.map(([k]) => `<td class="${SEC_NUM.includes(k) ? 'r' : ''}">${secCell(k, r)}</td>`).join('')}<td>${r.actions.map(a => `<button class="btn small ${a.key === 'cancelcert' || a.key === 'forfeit' ? 'danger' : ''}" data-act="${r.kind === 'cert' && ['transfer', 'cancelcert'].includes(a.key) ? a.key : 'sec-' + a.key}" data-id="${esc(r.id)}">${esc(a.label)}</button>`).join(' ')}</td></tr>`).join('') || `<tr><td colspan="${cols.length + 1}" class="muted">No securities match.</td></tr>`}</tbody></table></section>
    <p class="muted">Transfer and cancel work on share certificates. Repurchase buys back unvested restricted shares. Exercise and settle turn awards into shares (SARs pay out the gain). Cancel / give up returns awards to the plan. Every action is added to the <a href="#/ledger">ledger</a>; nothing is overwritten.</p>`;
  }
  return `<div class="head"><h1>Manage equity</h1>${asOfBar()}</div>
  <nav class="tabs" aria-label="Security types">${SEC_TABS.map(([k, l]) => `<a href="${href(k)}" class="${tab === k ? 'on' : ''}">${esc(l)} (${count(k)})</a>`).join('')}</nav>
  ${body}`;
}

function givenUpPanel(st) {
  const list = givenUpList(st);
  return `<section class="card scroll"><h2>Awards given up and shares bought back</h2>
  <p class="muted">Awards a holder gave up (forfeited or surrendered) go back to the plan. Unvested restricted shares the company bought back are listed with what it paid.</p>
  <table><thead><tr><th>Date</th><th>What happened</th><th>Award</th><th>Type</th><th>Holder</th><th class="r">Units or shares</th><th class="r">Paid by the company</th><th>Reason</th></tr></thead><tbody>
  ${list.map(x => `<tr><td>${x.date}</td><td>${x.kind === 'forfeit' ? 'Given up' : 'Repurchased'}</td><td>${esc(x.label)}</td><td>${esc(x.type)}</td><td>${holderName(x.holderId)}</td><td class="r">${num(x.shares)}</td><td class="r">${x.kind === 'repurchase' ? money(x.amount, 2) : '—'}</td><td>${esc(x.reason) || '—'}</td></tr>`).join('') || '<tr><td colspan="8" class="muted">Nothing has been given up or bought back.</td></tr>'}</tbody></table></section>`;
}

// Signature status of the holder's 83(b) election document (a saved election template, or their co-founder packet).
// An election prepared for one issuance shows only on that issuance (electionActions).
const electionSig = (holderId) => { const e = latestFor(holderEnvs(holderId).filter(x => (/^template:[^:]+:election83b$/.test(x.docRef) && !(data.documents || []).find(d => d.id === x.docRef.split(':')[1])?.values?.txId) || x.docRef.startsWith('packet:'))); return e ? ` <span class="muted">Signature</span> ${envPill(e)}` : ''; };
// The election form for one issuance: prepare it from the ledger, then open it and send it to the holder to sign.
function electionActions(r) {
  const d = electionDoc(data, r.txId), can = storeCanWrite();
  if (!d) return can && r.status === 'due' ? `<p><a class="btn small primary" href="#/template/election83b?tx=${encodeURIComponent(r.txId)}">Prepare 83(b)</a> <span class="muted">Fills in the form from this issuance for you to check.</span></p>` : '';
  const env = sigFor('template', d.id, 'election83b'), menu = menuFor(env), live = can && r.status === 'due', step = electionSteps(d, env), diff = live ? electionDiffers(data, d, ui.asOf) : [];
  const notes = [live && !step.edit && 'To change the form, void the copy that is out for signature first.', step.changed && live && 'The form was changed after it was signed, so it has to be signed again.', diff.length && `Check before it is mailed: the form differs from the ledger on ${diff.join(', ')}.`].filter(Boolean);
  return `<div class="row" style="grid-column: 1 / -1">83(b) form ${pillOf(env)} <button type="button" class="btn small" data-act="doc" data-kind="saved" data-id="${esc(d.id)}">Open</button>${live && step.send ? ' ' + signSendBtn('template', 'election83b', d.id) : ''}${live && step.edit ? ` <a class="btn small" href="#/template/election83b?doc=${encodeURIComponent(d.id)}">Edit</a>` : ''}${menu ? ' ' + rowMenu(d.title, menu) : ''}</div>${notes.map(x => `<p class="muted">${esc(x)}</p>`).join('')}`;
}
function elections83bPanel(st) {
  const list = elections83b(data, st);
  const need = list.filter(r => r.status === 'due' || r.status === 'missed');
  const tracked = new Set(list.map(r => r.txId));
  const addable = effectiveLedger(data).filter(t => t.type === 'issue' && !tracked.has(t.id) && t.date <= ui.asOf);
  const LABEL = { due: 'Not mailed yet', filed: 'Filed on time', 'filed late': 'Mailed late', missed: 'Deadline missed', 'not needed': 'Not needed' };
  return `<div class="kpis">${kpi('Need filing', need.filter(r => r.status === 'due').length)}${kpi('Missed', need.filter(r => r.status === 'missed').length)}${kpi('Filed, proof not saved', list.filter(r => r.needsProof).length)}</div>
  <section class="card scroll"><h2>Holders who need an 83(b) election</h2>
  <p class="muted">Restricted stock (RSAs and founder stock that vests) is taxed as it vests unless the holder mails an 83(b) election to the IRS within 30 days of buying it. There is no extension. Filing on time is recorded below; the deadlines also appear on the <a href="#/deadlines">Deadlines</a> page.</p>
  <table><thead><tr><th>Holder</th><th class="r">Shares</th><th>Purchased</th><th>Deadline</th><th>Time left</th></tr></thead><tbody>
  ${need.map(r => `<tr><td>${holderName(r.holderId)}</td><td class="r">${num(r.shares)}</td><td>${r.date}</td><td>${r.due}</td><td>${r.status === 'missed' ? `<span class="tag missed">Missed by ${-r.daysLeft} day${r.daysLeft === -1 ? '' : 's'}</span>` : `${r.daysLeft} day${r.daysLeft === 1 ? '' : 's'}`}</td></tr>`).join('') || '<tr><td colspan="5" class="muted">No holders need an election right now.</td></tr>'}</tbody></table></section>
  <section class="card"><h2>Filing records</h2>
  ${list.map(r => `<form class="grid-form" data-form="e83-save" data-tx="${esc(r.txId)}"><h3>${holderName(r.holderId)} · ${num(r.shares)} shares bought ${r.date} <span class="tag ${ELECTION_TAG[r.status]}">${LABEL[r.status]}</span>${electionDoc(data, r.txId) ? '' : electionSig(r.holderId)}</h3>
    ${electionActions(r)}
    <label>Mailed on<input name="filedOn" type="date" value="${esc(r.filedOn)}"></label><label>Tracking number<input name="tracking" value="${esc(r.tracking)}"></label>
    <label class="check"><input type="checkbox" name="proofSaved" ${r.proofSaved ? 'checked' : ''}> Proof of mailing saved</label>
    ${r.packetId ? '' : `<label class="check"><input type="checkbox" name="notNeeded" ${r.status === 'not needed' ? 'checked' : ''}> No election needed</label>`}
    <button class="btn">Save</button></form>`).join('') || '<p class="muted">No restricted stock yet.</p>'}
  ${addable.length ? `<form class="grid-form" data-form="e83-add"><label>Track an election for another issuance<select name="txId" required><option value="">Choose…</option>${addable.map(t => `<option value="${esc(t.id)}">${t.date} · ${holderName(t.holderId)} · ${num(t.shares)} shares</option>`).join('')}</select></label><button class="btn">Add</button></form>` : ''}</section>`;
}

// A short task in a modal. The HTML is a card whose first <h2> becomes the dialog title. Forms inside
// submit through the same [data-form] handler as the rest of the page; a successful save re-renders,
// which closes the dialog, and a validation message is shown inside it.
function showDialog(html) {
  const m = html.match(/<h2>([\s\S]*?)<\/h2>/);
  openModal({ title: m ? plain(m[1]) : 'Details', html, root: app });
}
// Row actions that need a few details first (the rest are one click).
function secAction(key, id) {
  const st = deriveState(data, ui.asOf);
  if (key === 'cols-reset') { data.securityColumns = [...DEFAULT_SEC_COLUMNS]; save(); return render(); }
  if (key === 'repurchase') {
    const c = st.certs.find(x => x.id === id); if (!c) return;
    return showDialog(`<section class="card"><h2>Repurchase unvested shares from ${esc(c.label)}</h2><form class="grid-form" data-form="repurchase" data-id="${c.id}"><p class="muted">${holderName(c.holderId)} holds ${num(c.shares)} shares; ${num(c.unvested)} have not vested and can be bought back.</p>
      <label>Shares (max ${num(c.unvested)})<input name="shares" type="number" min="1" max="${c.unvested}" value="${c.unvested}"></label><label>Price per share <span class="muted">(blank pays the original ${price(c.price)})</span><input name="price" type="number" step="any" min="0"></label><label>Date<input name="date" type="date" value="${ui.asOf}"></label>
      <label>Reason<input name="reason" placeholder="e.g. left the company"></label><label class="check"><input type="checkbox" name="terminated"> Their service ended, so stop vesting</label><label>Why service ended <span class="muted">(only if ticked; a termination without cause or for good reason can trigger acceleration)</span><select name="terminationReason">${Object.entries(TERMINATION_REASONS).map(([r, l]) => `<option value="${r}" ${r === 'other' ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select></label><button class="btn primary">Repurchase</button></form></section>`);
  }
  if (key === 'vesting') {
    const c = st.certs.find(x => x.id === id); if (!c || !c.restricted) return;
    const r = c.restricted;
    return showDialog(`<section class="card"><h2>Vesting terms of ${esc(c.label)}</h2><form class="grid-form" data-form="vest-amend" data-id="${c.id}">
      <p class="muted">${holderName(c.holderId)} holds ${num(c.shares)} shares. Saving adds a ledger entry that sets the terms for these shares, dated the issue date so the terms apply to the whole history; the original issue entry is not changed.</p>
      <label>Vesting start<input name="vestStart" type="date" value="${esc(r.vestStart)}" required></label><label>Vesting months<input name="months" type="number" min="1" value="${r.months}" required></label><label>Cliff months<input name="cliffMonths" type="number" min="0" value="${r.cliffMonths || 0}"></label>
      ${accelInputs(r)}
      <p class="muted">Acceleration applies when you record a sale of the company on <a href="#/sale">Sale &amp; acceleration</a> and, for a double trigger, the holder's departure (use Record departure, or the termination reason on a repurchase).</p>
      <button class="btn primary">Record terms</button></form></section>`);
  }
  if (key === 'depart') {
    const c = st.certs.find(x => x.id === id); if (!c || !c.restricted) return;
    return showDialog(`<section class="card"><h2>Record the departure of ${holderName(c.holderId)} (${esc(c.label)})</h2><form class="grid-form" data-form="cert-terminate" data-id="${c.id}">
      <p class="muted">Vesting stops on this date. The company can then buy back the unvested shares with Repurchase.${c.restricted.acceleration === 'double' ? ' These shares have a double trigger: a termination without cause or for good reason close to a sale vests them early, and before any sale the unvested shares cannot be repurchased during the protection period.' : ''}</p>
      <label>Departure date<input name="date" type="date" value="${ui.asOf}" required></label><label>Reason<select name="reason">${Object.entries(TERMINATION_REASONS).map(([r, l]) => `<option value="${r}" ${r === 'other' ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select></label>
      <button class="btn danger">Record departure</button></form></section>`);
  }
  const g = st.grants.find(x => x.id === id); if (!g) return;
  if (key === 'exercise' || key === 'settle') {
    const sar = g.awardType === 'SAR'; const f = fmvAt(data, ui.asOf);
    return showDialog(`<section class="card"><h2>${key === 'settle' ? 'Settle' : sar ? 'Pay out' : 'Exercise'} ${esc(g.label)}</h2><form class="grid-form" data-form="${key}" data-id="${g.id}"><p class="muted">${num(g.exercisable)} ${AWARD_NOUN[g.awardType]} can be ${key === 'settle' ? 'settled' : sar ? 'paid out' : 'exercised'} now.</p>
      <label>Quantity (max ${num(g.exercisable)})<input name="shares" type="number" min="1" max="${g.exercisable}" value="${g.exercisable}"></label><label>Date<input name="date" type="date" value="${ui.asOf}"></label>
      ${sar ? `<label>Value per share <span class="muted">(blank uses the 409A value${f ? ', ' + price(f.value) : ''})</span><input name="fmv" type="number" step="any" min="0"></label><label>Paid in<select name="settleIn"><option value="cash" ${g.settleIn !== 'shares' ? 'selected' : ''}>Cash</option><option value="shares" ${g.settleIn === 'shares' ? 'selected' : ''}>Shares (net of the base price)</option></select></label>` : ''}
      <button class="btn primary">${key === 'settle' ? 'Settle' : sar ? 'Pay out' : 'Exercise'}</button></form></section>`);
  }
  if (key === 'forfeit') {
    return showDialog(`<section class="card"><h2>Cancel or give up ${esc(g.label)}</h2><form class="grid-form" data-form="forfeit" data-id="${g.id}"><p class="muted">${holderName(g.holderId)} gives up units they haven't exercised. They go back to the plan, unvested ones first.</p>
      <label>Units (max ${num(g.outstanding)})<input name="shares" type="number" min="1" max="${g.outstanding}" value="${g.outstanding}"></label><label>Date<input name="date" type="date" value="${ui.asOf}"></label><label>Reason<input name="reason" placeholder="optional"></label><button class="btn danger">Give up</button></form></section>`);
  }
}

function safeTable(list) {
  return `<div class="scroll"><table><thead><tr><th>Instrument</th><th>Type</th><th>Investor</th><th class="r">Principal</th><th class="r">Interest</th><th class="r">Converts as of ${ui.asOf}</th><th class="r">Valuation cap</th><th class="r">Discount</th><th>Date</th><th>Maturity</th><th>Status</th></tr></thead><tbody>
  ${list.map(s => `<tr><td>${esc(s.label)}</td><td>${s.kind === 'note' ? 'Convertible note' : 'SAFE'}</td><td>${holderName(s.holderId)}</td><td class="r">${money(s.amount)}</td><td class="r">${s.kind === 'note' ? pct(s.rate || 0, 1) : '—'}</td><td class="r">${money(convertibleAmount(s, ui.asOf))}</td><td class="r">${s.cap ? money(s.cap) : 'None'}</td><td class="r">${pct(s.discount || 0, 0)}</td><td>${s.date}</td><td>${s.maturity || '—'}</td><td>${s.status}</td></tr>`).join('')}</tbody></table></div>`;
}
function mfnPanel(st) {
  const ups = mfnUpgrades(data, st);
  if (!ups.length) return '';
  const terms = (t) => `cap ${t.cap ? money(t.cap) : 'none'}, discount ${pct(t.discount, 0)}`;
  return `<section class="card"><h2>MFN upgrades available</h2><p class="muted">These SAFEs have a most-favoured-nation clause, and a SAFE issued later has better terms. The holder may choose to adopt them. Applying records an amendment in the ledger; the original entry stays.</p>
  <table><thead><tr><th>SAFE</th><th>Investor</th><th>Now</th><th>Could adopt</th><th></th></tr></thead><tbody>${ups.map(u => `<tr><td>${esc(u.label)}</td><td>${holderName(u.holderId)}</td><td>${terms(u.current)}</td><td>${terms(u.offer)} <span class="muted">from ${esc(u.fromLabel)}</span></td><td><button class="btn small" data-act="mfn-apply" data-id="${u.safeId}">Apply</button></td></tr>`).join('')}</tbody></table></section>`;
}
function safes() {
  const st = deriveState(data, ui.asOf);
  return `<div class="head"><h1>SAFEs &amp; notes</h1></div>
  <details class="card" open><summary>Record a SAFE or convertible note</summary><form class="grid-form" data-form="safe">
    <label>Type<select name="kind"><option value="safe">SAFE</option><option value="note">Convertible note</option></select></label>
    <label>Investor<select name="holderId" required>${holderOptions()}</select></label>
    <label>Amount (principal)<input name="amount" type="number" min="1" required></label>
    <label>Valuation cap<input name="cap" type="number" min="0" placeholder="none"></label>
    <label>Discount %<input name="discount" type="number" min="0" max="99" value="0"></label>
    <label>Date<input name="date" type="date" value="${today()}"></label>
    <label>Interest % per year (notes)<input name="rate" type="number" min="0" max="50" step="0.1" value="0"></label>
    <label>Maturity date (notes)<input name="maturity" type="date"></label>
    <label class="check"><input type="checkbox" name="proRata"> Pro-rata right in the next round</label>
    <label class="check"><input type="checkbox" name="mfn"> Most-favoured-nation (MFN) clause</label>
    <button class="btn primary">Record</button></form></details>
  ${mfnPanel(st)}
  ${(() => { const rows = st.safes.filter(s => s.status === 'outstanding' && (s.proRata || s.mfn || s.amendedOn)); return rows.length ? `<section class="card scroll"><h2>Side terms</h2><table><thead><tr><th>Instrument</th><th>Investor</th><th>Pro-rata right</th><th>MFN</th><th>Terms changed</th></tr></thead><tbody>${rows.map(s => `<tr><td>${esc(s.label)}</td><td>${holderName(s.holderId)}</td><td>${s.proRata ? 'Yes' : '—'}</td><td>${s.mfn ? 'Yes' : '—'}</td><td>${s.amendedOn ? `${s.amendedOn}: cap ${s.cap ? money(s.cap) : 'none'}, discount ${pct(s.discount || 0, 0)}` : '—'}</td></tr>`).join('')}</tbody></table></section>` : ''; })()}
  <section class="card">${st.safes.length ? safeTable(st.safes) : emptyState('No convertibles on file', 'A SAFE or note sits outside the scale until it converts. Record one above and it is tracked here with its cap and discount.')}<p class="muted">SAFEs convert their amount; convertible notes convert their principal plus simple interest up to the round date. Both convert into preferred shares in the next priced round at the lower of the cap price and the discounted round price — see <a href="#/round">Model a round</a>.</p></section>`;
}

const TX = { issue: 'Shares issued', transfer: 'Shares transferred', cancel_cert: 'Certificate cancelled', pool: 'Plan reserve increased', grant: 'Options granted', exercise: 'Options exercised', terminate: 'Service terminated', settle: 'RSUs settled', forfeit: 'Award given up', repurchase: 'Shares repurchased', safe: 'SAFE recorded', safe_convert: 'SAFE converted', safe_amend: 'SAFE terms amended', vesting_amend: 'Vesting terms recorded', change_of_control: 'Change of control',
  correction: 'Entry corrected', holder_merge: 'Stakeholders merged' };
function txDetail(t) {
  switch (t.type) {
    case 'correction': return correctionDetail(data, t, txDetail);
    case 'issue': return `${num(t.shares)} ${clsName(t.classId)} to ${holderName(t.holderId)} at ${price(t.price)}`;
    case 'transfer': return `${num(t.shares)} shares to ${holderName(t.toHolderId)}`;
    case 'pool': return `+${num(t.shares)} to ${esc(data.pools.find(p => p.id === t.poolId)?.name)}`;
    case 'grant': return `${esc(t.label)}: ${num(t.shares)} to ${holderName(t.holderId)} at ${price(t.strike)}`;
    case 'exercise': return `${num(t.shares)} of ${esc(data.ledger.find(x => x.id === t.grantId)?.label)}`;
    case 'terminate': return `${esc(data.ledger.find(x => x.id === t.grantId)?.label || (t.holderId ? holderName(t.holderId) : t.certId ? holderName(data.ledger.find(x => x.id === t.certId)?.holderId) + ' (restricted shares)' : ''))}${t.reason && t.reason !== 'other' ? ' (' + esc(t.reason.replace('_', ' ')) + ')' : ''}`;
    case 'change_of_control': return `${esc(t.note || 'Company sold')}${t.acquirerAssumes === false ? ' · awards not assumed' : ''}`;
    case 'settle': return `${t.shares == null ? 'All vested units' : num(t.shares) + ' units'} of ${esc(data.ledger.find(x => x.id === t.grantId)?.label)} into shares`;
    case 'forfeit': return `${t.shares == null ? 'All units' : num(t.shares) + ' units'} of ${esc(data.ledger.find(x => x.id === t.grantId)?.label)} given up${t.reason ? ' (' + esc(t.reason) + ')' : ''}`;
    case 'repurchase': return `${t.shares == null ? 'All unvested shares' : num(t.shares) + ' shares'} bought back from ${data.ledger.find(x => x.id === t.certId)?.holderId ? holderName(data.ledger.find(x => x.id === t.certId).holderId) : 'the holder'}${t.price != null ? ' at ' + price(t.price) : ''}`;
    case 'vesting_amend': { const r = t.restricted || (t.vesting ? { months: t.vesting.months, cliffMonths: t.vesting.cliff } : {}); const ac = [t, t.restricted, t.vesting].find(b => b && (b.acceleration || b.accel) !== undefined); const sched = r.months ? `${r.months} months${r.cliffMonths ? `, ${r.cliffMonths}-month cliff` : ''}${r.vestStart ? ` from ${esc(r.vestStart)}` : ''}` : ''; return `${esc(holderName(data.ledger.find(x => x.id === t.certId)?.holderId))}: ${[sched, ac ? esc(describeAcceleration({ ...(t.vesting || {}), ...(t.restricted || {}), ...t })) : ''].filter(Boolean).join('; ')}`; }
    case 'safe_amend': return `${esc(data.ledger.find(x => x.id === t.safeId)?.label)}: cap ${t.cap ? money(t.cap) : 'none'}, discount ${pct(t.discount || 0, 0)}${t.fromSafeId ? ` (terms of ${esc(data.ledger.find(x => x.id === t.fromSafeId)?.label)})` : ''}`;
    case 'safe': return `${t.kind === 'note' ? 'Note ' + pct(t.rate || 0, 1) + ' interest: ' : ''}${money(t.amount)} from ${holderName(t.holderId)}${t.cap ? ', cap ' + money(t.cap) : ''}`;
    case 'safe_convert': return `${esc(data.ledger.find(x => x.id === t.safeId)?.label)} → ${num(t.shares)} shares`;
    default: return '';
  }
}
function ledgerTable(list, { select = false } = {}) {
  return `<div class="scroll"><table><thead><tr><th>Date</th><th>Event</th><th>Detail</th></tr></thead><tbody>${list.map(t => `<tr${select ? selAttrs(t.id) : ''}><td>${t.date}</td><td>${TX[t.type] || t.type}${correctionTag(data, t)}</td><td>${txDetail(t)}${t.note ? ` <span class="muted">— ${esc(t.note)}</span>` : ''}</td></tr>`).join('')}</tbody></table></div>`;
}
function ledger() {
  const list = [...data.ledger].sort((a, b) => b.date.localeCompare(a.date));
  return `<div class="head"><h1>Transaction ledger</h1><button class="btn" data-act="undo" ${lastUndoable(data) ? '' : 'disabled'}>Undo last recorded</button></div>
  <p class="muted">Every number in this app is calculated from this list. Nothing is overwritten: changes are new entries, and "as of" dates replay the list up to that day.</p>
  ${splitView('ledger', `<section class="card">${ledgerTable(list, { select: true })}</section>`)}`;
}

// ---------------- Detail pane and decisions ----------------
// A row on the ledger, stakeholders, documents and decisions pages opens its record beside the list (pane.js). The
// selection is ?sel=<id> in the address; under 768px the same content opens in the drawer.
let paneNarrow = null; // { pane, key } for the narrow-screen drawer, opened by syncPaneDrawer() once the page is drawn
const selId = () => query().get('sel') || '';
const selAttrs = (id) => ` data-sel="${esc(id)}" tabindex="0"${selId() === id ? ' aria-current="true"' : ''}`;
const selectRow = (id) => { location.hash = withQuery(route()[0], { sel: id }); };
const closePane = () => { location.hash = withQuery(route()[0], { sel: '' }); };
function splitView(page, list) {
  const id = selId(); const pane = id ? paneFor(page, id) : null;
  if (pane && isNarrow()) { paneNarrow = { pane, key: page + ':' + id }; return list; }
  return splitHtml({ list, pane });
}
function syncPaneDrawer() { showPaneDrawer(paneNarrow?.pane || null, paneNarrow?.key || '', closePane); }
installPane({ select: selectRow, close: closePane, selected: () => !!selId() });

const paneFor = (page, id) => ({ ledger: txPane, stakeholders: holderPane, documents: docPane, decisions: decisionPane })[page]?.(id) || null;
const paneBody = (...parts) => `<div class="pane-body">${parts.filter(Boolean).join('')}</div>`;
const paneKv = (rows) => `<table class="kv"><tbody>${rows.filter(Boolean).map(([k, v, fig]) => `<tr><th scope="row">${k}</th><td${fig ? ' class="r"' : ''}>${v}</td></tr>`).join('')}</tbody></table>`;
const paneList = (h, items) => items.length ? `<h3>${h}</h3><ul class="pane-list">${items.map(i => `<li>${i}</li>`).join('')}</ul>` : '';
const paneLinks = (links) => `<p class="pane-foot">${links.map(([href, label]) => `<a class="btn small" href="${href}">${label}</a>`).join(' ')}</p>`;
const DEC_TAG = { accepted: 'ok', rejected: 'bad', issued: 'info', resolved: 'info' };
// A settled import conflict, drawn as the same columns the review showed, read-only, with the chosen source marked.
const conflictOf = (d) => d.resolution ? conflictHtml({ id: d.resolution.conflictId, field: d.resolution.field, values: d.resolution.values, evidence: d.resolution.evidence, message: '' }, { choice: d.resolution.chosen, readOnly: true }) : '';
const decTag = (a) => `<span class="tag ${DEC_TAG[a] || ''}">${esc(ACTION_LABEL[a] || a)}</span>`.replace('class="tag "', 'class="tag"');
// "Decided by X on date" for every decision that names a record.
const decidedBy = (list) => paneList('Decision', list.map(d => `Decided by <b>${esc(d.actor)}</b> on <span class="fig">${esc(decisionDay(d))}</span> ${decTag(d.action)}<small class="muted">${esc(SOURCE_LABEL[d.source] || d.source)}${d.summary ? ': ' + esc(d.summary) : ''}</small>${conflictOf(d)}`));

function txPane(id) {
  const t = data.ledger.find(x => x.id === id); if (!t) return null;
  const cls = t.classId && data.classes.find(c => c.id === t.classId);
  const docs = [];
  if (t.type === 'safe') { const e = sigFor('safe', t.id); docs.push(`${esc(t.label || 'SAFE')} ${envPill(e) || ''}`); }
  for (const l of (data.signedLinks || []).filter(x => x.kind === 'ledger' && x.refId === t.id)) {
    const e = sigEnvs().find(x => x.id === l.envelopeId), r = (uploads.signed || []).find(x => x.id === l.importId);
    docs.push(`${esc(e?.title || r?.title || r?.filename || 'Signed document')} ${e ? envPill(e) : '<span class="tag signed">Signed</span>'}`);
  }
  if (t.importedFrom) { const u = (uploads.list || []).find(x => x.id === t.importedFrom); docs.push(`${u ? esc(u.filename) : 'Imported document'} <span class="muted">filed with the import</span>`); }
  return { title: `${TX[t.type] || t.type} · ${t.date}`, html: paneBody(
    paneKv([['Date', t.date], ['Event', esc(TX[t.type] || t.type)], ['Detail', txDetail(t) || '—'], t.holderId && ['Holder', `<a href="#/stakeholder/${esc(t.holderId)}">${holderName(t.holderId)}</a>`],
      cls && ['Class', esc(cls.name)], t.shares != null && ['Shares', num(t.shares), true], t.price != null && ['Price', price(t.price), true], t.note && ['Note', esc(t.note)],
      t.recorded && ['Recorded', esc(String(t.recorded).slice(0, 10)) + (t.by ? ' by ' + esc(t.by) : '')]]),
    paneList('Signed documents', docs), docs.length ? '' : '<h3>Signed documents</h3><p class="muted">None linked to this entry.</p>',
    decidedBy(decisionsFor(data, { ledgerId: id })), correctionPanel(data, t, storeCanWrite()),
    paneLinks([...(t.holderId ? [[`#/stakeholder/${esc(t.holderId)}`, 'Open stakeholder']] : []), ['#/documents', 'Open documents']])) };
}
function holderPane(id) {
  const s = data.stakeholders.find(x => x.id === id); if (!s) return null;
  const st = deriveState(data, ui.asOf); const r = capTable(data, st).rows.find(x => x.holderId === id) || { shares: 0, options: 0, pctFD: 0 };
  const access = accessStatus(data, st, s);
  return { title: s.name, html: paneBody(
    paneKv([['Relationship', esc(s.relationship) || '—'], ['Type', esc(s.type)], s.title && ['Job title', esc(s.title)], ['Email', esc(s.email) || '—'], s.costCenter && ['Cost center', esc(s.costCenter)],
      ['Access', `<span class="tag ${access.code === 'invited' ? 'issued' : access.code === 'ready' ? 'approved' : 'draft'}">${esc(access.label)}</span>`],
      ['Shares', num(r.shares), true], ['Options', num(r.options), true], ['Fully diluted', pct(r.pctFD), true]]),
    paneList('Signed documents', holderEnvs(id, st.safes).slice(0, 8).map(e => `${esc(e.title)} ${envPill(e)}<small class="muted">${esc(whenText(e.updatedAt))}</small>`)),
    paneLinks([[`#/stakeholder/${esc(id)}`, 'Open full page']])) };
}
function docPane(id) {
  const d = (data.documents || []).find(x => x.id === id);
  if (d) {
    const tpl = TEMPLATES.find(t => t.id === d.templateId);
    return { title: d.title, html: paneBody(
      paneKv([['Template', esc(tpl?.name || '—')], d.values?.party && ['Other party', holderName(d.values.party)], ['Created', esc((d.created || '').slice(0, 10)) || '—'], ['Signature', sigCell('template', d.id, d.templateId)]]),
      decidedBy(decisionsFor(data, { docId: id })),
      `<p class="pane-foot"><button type="button" class="btn small" data-act="doc" data-kind="saved" data-id="${esc(id)}">Open</button> <a class="btn small" href="#/template/${esc(d.templateId)}?doc=${esc(d.id)}">Open full page</a></p>`) };
  }
  const u = (uploads.list || []).find(x => x.id === id);
  if (u) return { title: u.filename, html: paneBody(
    paneKv([['Type', esc(u.typeLabel || u.type)], ['Uploaded', esc(new Date(u.uploadedAt).toISOString().slice(0, 10)) + (u.uploadedBy ? ' by ' + esc(u.uploadedBy) : '')], ['Applied', u.applied?.length ? esc(u.applied.map(a => a.label).join('; ')) : 'Filed only']]),
    decidedBy(decisionsFor(data, { docId: id })),
    `<p class="pane-foot"><button type="button" class="btn small" data-docimp="open" data-id="${esc(id)}">Details</button> <a class="btn small" href="#/documents">Open full page</a></p>`) };
  const e = sigEnvs().find(x => x.id === id);
  if (e) return { title: e.title, html: paneBody(
    paneKv([['Status', envPill(e)], ['Signers', (e.signers || []).map(sg => `${esc(sg.name || sg.email)} ${signPill(sg.status === 'notified' && sg.viewedAt ? 'viewed' : sg.status)}`).join('<br>') || '—'], ['Updated', esc(whenText(e.updatedAt))]]),
    paneLinks([['#/documents', 'Open full page']])) };
  return null;
}
function decisionPane(id) {
  const d = (data.decisions || []).find(x => x.id === id); if (!d) return null;
  const tx = (d.ledgerIds || []).map(i => data.ledger.find(t => t.id === i)).filter(Boolean);
  const docs = (d.docIds || []).map(i => {
    const a = (data.documents || []).find(x => x.id === i), u = (uploads.list || []).find(x => x.id === i), set = drafts().find(x => x.id === i);
    return a ? `<a href="#/documents?sel=${esc(i)}">${esc(a.title)}</a>` : u ? `<a href="#/documents?sel=${esc(i)}">${esc(u.filename)}</a>` : set ? `<a href="#/draft/${esc(i)}">${esc(set.name)}</a>` : `<span class="muted">${esc(i)}</span>`;
  });
  return { title: `${ACTION_LABEL[d.action] || d.action} · ${SOURCE_LABEL[d.source] || d.source}`, html: paneBody(
    paneKv([['When', `<span class="fig">${esc(decisionDay(d))}</span> ${esc(new Date(d.at).toTimeString().slice(0, 5))}`], ['Decided by', esc(d.actor)], ['Kind', esc(d.kind)], ['Action', decTag(d.action)], ['Source', esc(SOURCE_LABEL[d.source] || d.source)], ['Summary', esc(d.summary) || '—']]),
    d.resolution ? `<h3>Conflict</h3>${conflictOf(d)}` : '',
    paneList('Ledger entries', tx.map(t => `<a href="#/ledger?sel=${esc(t.id)}">${esc(TX[t.type] || t.type)} · ${esc(t.date)}</a>`)),
    paneList('Documents', docs),
    paneLinks([['#/ledger', 'Open ledger']])) };
}
function decisionsView() {
  const q = query(); const f = { source: q.get('source') || '', action: q.get('action') || '', from: q.get('from') || '', to: q.get('to') || '' };
  const base = 'decisions';
  const t = tableQuery(filterDecisions(allDecisions(data), f), (r, k) => k === 'name' ? `${r.summary} ${r.actor} ${r.source}` : k === 'source' ? (SOURCE_LABEL[r.source] || r.source) : (r[k] ?? ''));
  const filtered = f.source || f.action || f.from || f.to || t.search;
  const list = `<form class="row searchbar decfilter" data-form="dec-filter" role="search" aria-label="Filter decisions">
    <input name="search" type="search" placeholder="Search decisions" value="${esc(t.search)}" aria-label="Search decisions">
    <label class="asof">Source <select name="source" aria-label="Source"><option value="">All sources</option>${DECISION_SOURCES.map(x => `<option value="${x}" ${x === f.source ? 'selected' : ''}>${esc(SOURCE_LABEL[x])}</option>`).join('')}</select></label>
    <label class="asof">Action <select name="action" aria-label="Action"><option value="">All actions</option>${DECISION_ACTIONS.map(x => `<option value="${x}" ${x === f.action ? 'selected' : ''}>${esc(ACTION_LABEL[x])}</option>`).join('')}</select></label>
    <label class="asof">From <input type="date" name="from" value="${esc(f.from)}"></label><label class="asof">To <input type="date" name="to" value="${esc(f.to)}"></label>
    <button class="btn">Filter</button>${filtered ? '<a class="btn ghost" href="#/decisions">Clear</a>' : ''}</form>
  <section class="card"><div class="scroll"><table><thead><tr>${sortHead(base, 'at', 'When', t.ordering, '')}${sortHead(base, 'actor', 'Decided by', t.ordering, '')}${sortHead(base, 'kind', 'Kind', t.ordering, '')}${sortHead(base, 'action', 'Action', t.ordering, '')}${sortHead(base, 'source', 'Source', t.ordering, '')}<th>Summary</th></tr></thead><tbody>
  ${t.list.map(d => `<tr${selAttrs(d.id)}><td><span class="fig">${esc(decisionDay(d))}</span></td><td>${esc(d.actor)}</td><td><span class="tag">${esc(d.kind)}</span></td><td>${decTag(d.action)}</td><td>${esc(SOURCE_LABEL[d.source] || d.source)}</td><td class="wrap">${esc(d.summary)}</td></tr>`).join('') || `<tr><td colspan="6" class="muted">${filtered ? 'No decisions match.' : 'No decisions recorded yet. Accepting or rejecting an import, or issuing a draft set, adds one here.'}</td></tr>`}
  </tbody></table></div>${pagerHtml(base, t)}</section>`;
  return `<div class="head"><h1>Decisions</h1></div>
  <p class="muted">Who accepted or rejected each import and who issued each draft set, and when. Entries are only ever added; they are included when you export the company data.</p>
  ${splitView('decisions', list)}`;
}

function round() {
  const st = deriveState(data, ui.asOf); const ct = capTable(data, st);
  const f = ui.roundForm;
  const r = modelRound(data, st, { preMoney: +f.preMoney, investment: +f.investment, targetPoolPct: f.targetPoolPct / 100, includeSafes: f.includeSafes });
  const before = ct.rows.map(x => ({ id: x.holderId, fd: x.fd }));
  const after = Object.fromEntries(before.map(x => [x.id, x.fd]));
  for (const s of r.safes) after[s.safe.holderId] = (after[s.safe.holderId] || 0) + s.shares;
  const pr = proRataRights(data, st, r);
  const take = f.proRataTake && pr.rows.length;
  if (take) for (const x of pr.rows) after[x.holderId] = (after[x.holderId] || 0) + x.maxShares;
  const leadShares = take ? pr.leadShares : r.newShares;
  const rows = Object.keys(after).map(id => ({ id, b: before.find(x => x.id === id)?.fd || 0, a: after[id] }));
  return `<div class="head"><h1>Model a priced round</h1></div>
  <section class="card"><form class="grid-form" data-form="roundinput">
    <label>Pre-money valuation<input name="preMoney" type="number" value="${f.preMoney}"></label>
    <label>New investment<input name="investment" type="number" value="${f.investment}"></label>
    <label>Unallocated pool after round %<input name="targetPoolPct" type="number" step="0.1" value="${f.targetPoolPct}"></label>
    <label class="check"><input name="includeSafes" type="checkbox" ${f.includeSafes ? 'checked' : ''}> Convert outstanding SAFEs</label>
    <label class="check"><input name="proRataTake" type="checkbox" ${f.proRataTake ? 'checked' : ''}> Pro-rata holders take their full allocation</label>
    <label>New class name<input name="className" value="${esc(f.className)}"></label>
    <label>Lead investor name<input name="investor" value="${esc(f.investor)}"></label>
  </form></section>
  <div class="kpis">${kpi('Price per share', price(r.price))}${kpi('Post-money valuation', money(r.postMoney))}${kpi('New investor shares', num(r.newShares))}${kpi('Pool top-up', num(r.poolAdd))}${kpi('SAFE conversion shares', num(r.safes.reduce((a, s) => a + s.shares, 0)))}${kpi('Post-round fully diluted', num(r.post))}</div>
  ${r.safes.length ? `<section class="card"><h2>SAFE &amp; note conversions</h2><table><thead><tr><th>Instrument</th><th class="r">Principal</th><th class="r">Converting amount</th><th class="r">Conversion price</th><th class="r">Shares</th></tr></thead><tbody>${r.safes.map(s => `<tr><td>${esc(s.safe.label)} (${holderName(s.safe.holderId)})</td><td class="r">${money(s.safe.amount)}</td><td class="r">${money(s.amount)}</td><td class="r">${price(s.price)}</td><td class="r">${num(s.shares)}</td></tr>`).join('')}</tbody></table></section>` : ''}
  ${pr.rows.length ? `<section class="card scroll"><h2>Pro-rata rights</h2><table><thead><tr><th>Investor</th><th>From</th><th class="r">Owned before new money</th><th class="r">Pro-rata %</th><th class="r">Can buy (shares)</th><th class="r">Can invest</th></tr></thead><tbody>
  ${pr.rows.map(x => `<tr><td>${holderName(x.holderId)}</td><td>${esc(x.labels.join(', '))}</td><td class="r">${num(x.owned)}</td><td class="r">${pct(x.pct)}</td><td class="r">${num(x.maxShares)}</td><td class="r">${money(x.maxAmount)}</td></tr>`).join('')}</tbody>
  <tfoot><tr><td colspan="4">Reserved for pro-rata</td><td class="r">${num(pr.totalShares)}</td><td class="r">${money(pr.totalAmount)}</td></tr><tr><td colspan="4">Left for ${esc(f.investor)}</td><td class="r">${num(pr.leadShares)}</td><td class="r">${money(pr.leadAmount)}</td></tr></tfoot></table>
  <p class="muted">A pro-rata right lets an investor keep their stake by buying part of this round: their share of the company just before the new money, times the new shares. It comes out of the round, so the round size stays the same. ${take ? 'The table below assumes every holder takes it.' : 'Tick "Pro-rata holders take their full allocation" to see the effect below.'}</p></section>` : ''}
  <section class="card scroll"><h2>Ownership before and after</h2><table><thead><tr><th>Stakeholder</th><th class="r">Before</th><th class="r">Before %</th><th class="r">After</th><th class="r">After %</th><th class="r">Change</th></tr></thead><tbody>
  ${rows.map(x => `<tr><td>${holderName(x.id)}</td><td class="r">${num(x.b)}</td><td class="r">${pct(x.b / ct.fullyDiluted)}</td><td class="r">${num(x.a)}</td><td class="r">${pct(x.a / r.post)}</td><td class="r">${pct(x.a / r.post - x.b / ct.fullyDiluted)}</td></tr>`).join('')}
  <tr><td>${esc(f.investor)} (new)</td><td class="r">0</td><td class="r">0.00%</td><td class="r">${num(leadShares)}</td><td class="r">${pct(leadShares / r.post)}</td><td class="r">${pct(leadShares / r.post)}</td></tr>
  <tr><td><i>Available pool</i></td><td class="r">${num(ct.poolAvailable)}</td><td class="r">${pct(ct.poolAvailable / ct.fullyDiluted)}</td><td class="r">${num(ct.poolAvailable + r.poolAdd)}</td><td class="r">${pct((ct.poolAvailable + r.poolAdd) / r.post)}</td><td class="r">${pct((ct.poolAvailable + r.poolAdd) / r.post - ct.poolAvailable / ct.fullyDiluted)}</td></tr>
  </tbody></table></section>
  ${protectiveNote(st, ['newRound', 'senior', 'charter', ...(r.poolAdd > 0 ? ['pool'] : [])])}
  <section class="card"><p>Applying records the new share class, the investor's shares, SAFE conversions and the pool increase in the ledger, dated today.</p><button class="btn primary" data-act="applyround">Close this round</button></section>`;
}

// Financing history: each priced round (one preferred class) and each SAFE, with the
// fully diluted count and post-money value right after the round closed.
function financing() {
  const rounds = data.classes.filter(c => c.kind === 'preferred').map(c => {
    const iss = effectiveLedger(data).filter(t => t.type === 'issue' && t.classId === c.id).sort((a, b) => a.date.localeCompare(b.date));
    if (!iss.length) return null;
    const close = iss[iss.length - 1].date;
    const ct = capTable(data, deriveState(data, close));
    const cash = iss.filter(t => t.source !== 'SAFE conversion').reduce((a, t) => a + t.shares * t.price, 0);
    const converted = iss.filter(t => t.source === 'SAFE conversion').reduce((a, t) => a + t.shares, 0);
    return { name: c.name, date: iss[0].date, close, shares: iss.reduce((a, t) => a + t.shares, 0), converted, cash, price: c.issuePrice, investors: new Set(iss.map(t => t.holderId)).size, post: ct.fullyDiluted * c.issuePrice, fd: ct.fullyDiluted };
  }).filter(Boolean).sort((a, b) => a.date.localeCompare(b.date));
  const safesAll = effectiveLedger(data).filter(t => t.type === 'safe').sort((a, b) => a.date.localeCompare(b.date));
  const st = deriveState(data, '9999-12-31');
  const total = rounds.reduce((a, r) => a + r.cash, 0) + safesAll.reduce((a, s) => a + s.amount, 0);
  return `<div class="head"><h1>Financing history</h1></div>
  <div class="kpis">${kpi('Total raised', money(total))}${kpi('Priced rounds', rounds.length)}${kpi('SAFEs', safesAll.length)}${kpi('Latest post-money', rounds.length ? money(rounds[rounds.length - 1].post) : '—')}</div>
  <section class="card scroll"><h2>Priced rounds</h2>${rounds.length ? `<table><thead><tr><th>Round</th><th>First closing</th><th>Last closing</th><th class="r">Price / share</th><th class="r">Shares issued</th><th class="r">From SAFEs</th><th class="r">Cash raised</th><th class="r">Investors</th><th class="r">Post-money (fully diluted)</th></tr></thead><tbody>
  ${rounds.map(r => `<tr><td>${esc(r.name)}</td><td>${r.date}</td><td>${r.close}</td><td class="r">${price(r.price)}</td><td class="r">${num(r.shares)}</td><td class="r">${r.converted ? num(r.converted) : '—'}</td><td class="r">${money(r.cash)}</td><td class="r">${r.investors}</td><td class="r">${money(r.post)}</td></tr>`).join('')}</tbody></table>` : '<p class="muted">No priced rounds yet.</p>'}</section>
  <section class="card scroll"><h2>SAFEs</h2>${safesAll.length ? safeTable(safesAll.map(s => st.safes.find(x => x.id === s.id) || s)) : '<p class="muted">No SAFEs yet.</p>'}</section>
  <p class="muted">Post-money here is the round's price times the fully diluted share count on its last closing day.</p>`;
}

// ---------- Model SAFEs: try hypothetical SAFEs against a priced round ----------
function safeTermsDefault(st) {
  const ct = capTable(data, st);
  const lastPref = [...data.classes].filter(c => c.kind === 'preferred').sort((a, b) => (b.seniority || 0) - (a.seniority || 0))[0];
  const pre = Math.round(((lastPref ? lastPref.issuePrice : 1) * ct.fullyDiluted * 2) / 100000) * 100000 || 10000000;
  return { preMoney: pre, investment: Math.round(pre * 0.2 / 100000) * 100000, targetPoolPct: 10, includeSafes: true };
}
function safemodel() {
  const st = deriveState(data, ui.asOf);
  const sm = ui.safeModel || (ui.safeModel = { safes: [], terms: safeTermsDefault(st), custom: false, holderId: data.stakeholders[0]?.id, tab: 'explore' });
  const terms = { preMoney: +sm.terms.preMoney, investment: +sm.terms.investment, targetPoolPct: sm.terms.targetPoolPct / 100, includeSafes: sm.terms.includeSafes, extraSafes: sm.safes };
  const sc = safeScenario(data, st, terms, sm.holderId);
  const r = sc.round;
  const colors = { holder: 'var(--vz-pref-1)', others: 'var(--vz-pool)', pool: 'var(--vz-pref-3)', safes: 'var(--vz-common)', investors: 'var(--vz-pref-2)' };
  const labels = { holder: holderName(sm.holderId), others: 'Other holders', pool: 'Option pool', safes: 'SAFE / note holders', investors: 'New investors' };
  const bar = (parts) => Object.keys(colors).map(k => `<i style="width:${(parts[k] * 100).toFixed(3)}%;background:${colors[k]}" title="${labels[k]} ${pct(parts[k])}"></i>`).join('');
  const ct = capTable(data, st);
  const tab = sm.tab;
  return `<div class="head"><h1>Model SAFEs</h1>${asOfBar()}</div>
  <div class="grid2">
  <section class="card"><h2>1. Investments</h2>
    ${sm.safes.length ? `<table><thead><tr><th>Investor</th><th class="r">Amount</th><th class="r">Cap</th><th class="r">Discount</th><th></th></tr></thead><tbody>${sm.safes.map((s, i) => `<tr><td>${esc(s.name)}</td><td class="r">${money(s.amount)}</td><td class="r">${s.cap ? money(s.cap) : 'None'}</td><td class="r">${pct(s.discount, 0)}</td><td><button class="btn small" data-act="sm-del" data-i="${i}">Remove</button></td></tr>`).join('')}</tbody></table>` : '<p class="muted">Start by adding the SAFEs you are thinking about raising. They are not saved to your records.</p>'}
    <details ${sm.safes.length ? '' : 'open'}><summary>Add investment</summary><form class="grid-form" data-form="sm-add">
      <label>Investor<input name="name" value="New SAFE investor" required></label><label>Amount<input name="amount" type="number" min="1" value="500000" required></label>
      <label>Post-money cap<input name="cap" type="number" min="0" value="${Math.round(+sm.terms.preMoney * 0.6)}"></label><label>Discount %<input name="discount" type="number" min="0" max="99" value="0"></label>
      <button class="btn primary">Add investment</button></form></details>
    ${st.safes.some(s => s.status === 'outstanding') ? `<label class="check"><input type="checkbox" data-sm-existing ${sm.terms.includeSafes ? 'checked' : ''}> Also convert the SAFEs already on record</label>` : ''}
  </section>
  <section class="card"><h2>2. Priced round terms</h2>
    ${sm.custom ? '' : '<p class="muted">To calculate ownership a priced round is needed. These are starting values based on your last price; <a href="#" data-act="sm-custom">enter your own terms</a>.</p>'}
    <form class="grid-form" data-form="sm-terms">
      <label>Raised amount<input name="investment" type="number" value="${sm.terms.investment}"></label>
      <label>Pre-money valuation<input name="preMoney" type="number" value="${sm.terms.preMoney}"></label>
      <label>Post-money option pool %<input name="targetPoolPct" type="number" step="0.01" value="${sm.terms.targetPoolPct}"></label>
    </form>
    <div class="kpis tight">${kpi('Post-money valuation', money(r.postMoney, 2))}${kpi('Price per share', '$' + r.price.toFixed(4))}${kpi('SAFE / note %', pct(r.safes.reduce((a, s) => a + s.shares, 0) / r.post))}${kpi('New investors %', pct(r.newShares / r.post))}</div>
  </section></div>
  <nav class="tabs" aria-label="Results">${[['explore', 'Explore'], ['stakeholders', 'Stakeholder breakdown'], ['classes', 'Share class breakdown']].map(([k, l]) => `<a href="#" data-act="sm-tab" data-tab="${k}" class="${tab === k ? 'on' : ''}">${l}</a>`).join('')}</nav>
  ${tab === 'explore' ? `<section class="card">
    <label class="asof">Stakeholder <select data-sm-holder>${data.stakeholders.map(s => `<option value="${s.id}" ${s.id === sm.holderId ? 'selected' : ''}>${esc(s.name)}</option>`).join('')}</select></label>
    <div class="kpis tight">${kpi('Ownership with these terms', `${pct(sc.parts.holder)} <small class="${sc.change < 0 ? 'neg' : 'pos'}">(${sc.change >= 0 ? '+' : ''}${pct(sc.change)})</small>`)}${kpi('Share value with these terms', money(sc.holderValue))}</div>
    <div class="stack-bar big">${bar(sc.parts)}</div>
    <ul class="legend inline">${Object.keys(colors).map(k => `<li><i style="background:${colors[k]}"></i>${labels[k]} <b>${pct(sc.parts[k])}</b></li>`).join('')}</ul>
    <h2>Ownership for different pre-money valuations</h2>
    <div class="range">${sc.range.map(x => `<div class="range-row"><span>${money(x.preMoney)}</span><div class="stack-bar">${bar(x.parts)}</div><b>${pct(x.parts.holder)}</b></div>`).join('')}</div>
  </section>` : tab === 'stakeholders' ? `<section class="card scroll"><table><thead><tr><th>Stakeholder</th><th class="r">Now</th><th class="r">Now %</th><th class="r">After round</th><th class="r">After %</th><th class="r">Value at round price</th></tr></thead><tbody>
    ${data.stakeholders.map(s => { const now = ct.rows.find(x => x.holderId === s.id)?.fd || 0; const add = r.safes.filter(x => x.safe.holderId === s.id).reduce((a, x) => a + x.shares, 0); return { s, now, after: now + add }; }).filter(x => x.after > 0).map(x => `<tr><td>${esc(x.s.name)}</td><td class="r">${num(x.now)}</td><td class="r">${pct(x.now / ct.fullyDiluted)}</td><td class="r">${num(x.after)}</td><td class="r">${pct(x.after / r.post)}</td><td class="r">${money(x.after * r.price)}</td></tr>`).join('')}
    ${r.safes.filter(x => !x.safe.holderId).map(x => `<tr><td>${esc(x.safe.name)} (SAFE)</td><td class="r">0</td><td class="r">0.00%</td><td class="r">${num(x.shares)}</td><td class="r">${pct(x.shares / r.post)}</td><td class="r">${money(x.shares * r.price)}</td></tr>`).join('')}
    <tr><td>New investors</td><td class="r">0</td><td class="r">0.00%</td><td class="r">${num(r.newShares)}</td><td class="r">${pct(r.newShares / r.post)}</td><td class="r">${money(r.newShares * r.price)}</td></tr>
    <tr><td><i>Option pool available</i></td><td class="r">${num(ct.poolAvailable)}</td><td class="r">${pct(ct.poolAvailable / ct.fullyDiluted)}</td><td class="r">${num(ct.poolAvailable + r.poolAdd)}</td><td class="r">${pct((ct.poolAvailable + r.poolAdd) / r.post)}</td><td></td></tr>
    </tbody></table></section>` : `<section class="card"><table><thead><tr><th>Class</th><th class="r">Shares after round</th><th class="r">%</th></tr></thead><tbody>${proFormaByClass(data, st, r, 'Next preferred').map(x => `<tr><td>${esc(x.name)}</td><td class="r">${num(x.shares)}</td><td class="r">${pct(x.pct)}</td></tr>`).join('')}</tbody><tfoot><tr><td>Total</td><td class="r">${num(r.post)}</td><td class="r">100%</td></tr></tfoot></table></section>`}
  <p class="muted">Each SAFE converts at the lower of its cap price and the round price less its discount. The pool is topped up before the round so it reaches the target after it. Nothing here is saved; record a SAFE on the SAFEs page once it's signed.</p>`;
}

function waterfallView() {
  const st = deriveState(data, ui.asOf);
  const w = waterfall(data, st, +ui.exit);
  return `<div class="head"><h1>Exit payout</h1>${asOfBar()}</div>
  ${protectiveNote(st, ['sale'])}
  <section class="card"><form class="grid-form" data-form="exitinput"><label>Exit value (sale price of the company)<input name="exit" type="number" value="${ui.exit}"></label>
  <input type="range" name="exitRange" min="0" max="500000000" step="1000000" value="${ui.exit}" aria-label="Exit value slider"></form></section>
  <div class="kpis">${kpi('Value per common share', price(w.commonPer))}${kpi('Paid to common & options', money(w.commonPay))}${w.classPay.map(c => kpi(esc(c.cls.name), money(c.amount) + (c.converted ? ' (converts)' : ' (takes preference)'))).join('')}${w.safePay.map(x => kpi(esc(x.safe.label || 'SAFE'), money(x.amount) + (x.converted ? ' (converts)' : x.safe.kind === 'note' ? ' (repaid)' : ' (cash-out)'))).join('')}</div>
  <section class="card scroll"><h2>Payout by stakeholder</h2><table><thead><tr><th>Stakeholder</th><th>From</th><th class="r">Payout</th><th class="r">Share of exit</th></tr></thead><tbody>
  ${w.holders.map(h => `<tr><td>${holderName(h.holderId)}</td><td>${h.parts.map(p => esc(p.kind)).join(', ')}</td><td class="r">${money(h.total)}</td><td class="r">${pct(h.total / (+ui.exit || 1))}</td></tr>`).join('')}</tbody></table>
  <p class="muted">Assumes every outstanding option is exercised if its exercise price is below the common value (${w.optionsInMoney} in the money), exercise cash is added to the proceeds. Each outstanding SAFE takes the greater of its purchase amount (ranking with preferred) or its as-converted share at its cap; notes are repaid with interest before any stock, or convert if that pays more.</p></section>`;
}

// Compliance & tax: 409A records, stock-based compensation expense, the ISO $100K rule,
// Form 3921 data for ISO exercises, and a QSBS holding-period estimate.
const comp = { volatility: 60, riskFree: 4, year: new Date().getFullYear() - 1, grossAssets: 0, cCorp: true, totalAssets: 0 };
function compliance() {
  const st = deriveState(data, ui.asOf);
  const fmvs = [...(data.fmvs || [])].sort((a, b) => b.date.localeCompare(a.date));
  const cur = fmvAt(data, ui.asOf);
  const sbc = sbcExpense(data, st, { volatility: comp.volatility / 100, riskFree: comp.riskFree / 100 });
  const iso = isoSplit(data, st);
  const f3921 = form3921(data, comp.year);
  const q = qsbsStatus(data, st, { grossAssets: comp.grossAssets, cCorp: comp.cCorp });
  const status = !cur ? '<span class="tag warn">No 409A on record</span>' : cur.valid ? `<span class="tag issued">Current until ${cur.expires}</span>` : `<span class="tag bad">${cur.roundAfter ? 'Out of date: priced round on ' + cur.roundAfter : 'Expired ' + cur.expires}</span>`;
  return `<div class="head"><h1>Compliance &amp; tax</h1>${asOfBar()}</div>
  <section class="card"><h2>Common stock fair market value</h2>
    <div class="kpis">${kpi('Current value per common share', cur ? price(cur.value) : '—')}${kpi('Valuation date', cur ? cur.date : '—')}${kpi('What it is', cur ? fmvTypeLabel(cur) : '—')}</div><p>${status}</p>
    <p class="muted">Options must be granted at or above the fair market value in effect on the grant date, and the grant form blocks a lower price unless a reason is typed. A value is treated as current for 12 months (from the report date for an independent appraisal), or until a priced round closes. Only a value recorded as an independent appraisal is a 409A valuation; the <a href="#/valuation">Valuation workbench</a> prepares draft estimates, not 409A valuations.</p>
    <form class="grid-form" data-form="fmv-add"><label>Valuation date<input name="date" type="date" value="${today()}" required></label><label>Value per common share<input name="value" type="number" min="0" step="0.0001" required></label><label>What kind of value is this?<select name="type" required><option value="">Choose…</option>${Object.entries(FMV_TYPES).map(([k, l]) => `<option value="${k}">${esc(l)}</option>`).join('')}</select></label><label>Appraiser <span class="muted">(independent appraisal)</span><input name="appraiser"></label><label>Report date <span class="muted">(independent appraisal)</span><input name="reportDate" type="date"></label><label>Note<input name="source" placeholder="e.g. board resolution of 2026-12-10"></label><button class="btn primary">Record value</button></form><p class="error" id="formerr"></p>
    ${fmvs.length ? `<h2>Valuation history</h2><div class="scroll"><table><thead><tr><th>Date</th><th class="r">Value</th><th class="r">Change</th><th class="r">Last preferred price</th><th class="r">Common / preferred</th><th>What it is</th><th>Current until</th><th class="r">Grants priced on it</th><th></th></tr></thead><tbody>${fmvHistory(data, ui.asOf).reverse().map(f => `<tr><td>${f.date}${f.current ? ' <span class="tag issued">current</span>' : ''}</td><td class="r">${price(f.value)}</td><td class="r">${f.change == null ? '—' : `<span class="${f.change < 0 ? 'neg' : 'pos'}">${f.change >= 0 ? '+' : ''}${pct(f.change, 1)}</span>`}</td><td class="r">${f.prefPrice ? price(f.prefPrice) : '—'}</td><td class="r">${f.ratio == null ? '—' : pct(f.ratio, 1)}</td><td>${f.type === 'independent' ? `<span class="tag issued">409A independent appraisal</span><br><small class="muted">${esc(fmvDetail(f).replace(/; current for.*/, ''))}</small>` : esc(fmvTypeLabel(f))}${f.type ? '' : `<br><small class="muted">${esc(f.source || '')}</small>`}</td><td>${f.until}${f.endedBy ? ` <small class="muted">(${f.endedBy})</small>` : ''}</td><td class="r">${f.grants ? `${f.grants} (${num(f.grantShares)} options)${f.below ? ` <span class="tag bad">${f.below} below value</span>` : ''}${f.staleGrants ? ` <span class="tag warn">${f.staleGrants} while out of date</span>` : ''}` : '—'}</td><td><button class="btn ghost small" data-act="fmv-del" data-id="${f.id}">Remove</button></td></tr>`).join('')}</tbody></table></div>
    <p class="muted">Common / preferred compares the 409A value with the price investors last paid for preferred shares. Common is usually worth less because preferred has a liquidation preference and other rights; the ratio typically rises toward 100% as a company nears an exit.</p>` : ''}
    <p class="muted">Need a fresh estimate? Use the <a href="#/valuation">Valuation workbench</a> to prepare a draft estimate and a data package for an independent appraiser.</p></section>
  <section class="card"><h2>Stock-based compensation expense</h2>
    <form class="grid-form" data-form="comp-input"><label>Expected volatility %<input name="volatility" type="number" min="1" max="200" value="${comp.volatility}"></label><label>Risk-free rate %<input name="riskFree" type="number" min="0" max="20" step="0.1" value="${comp.riskFree}"></label></form>
    <p class="muted">Each grant is valued at grant with Black-Scholes (stock price = 409A value at grant, expected term = (vesting years + 10) / 2), then expensed evenly over its vesting months. Expense stops at termination and unvested expense is reversed.</p>
    <div class="grid2"><div class="scroll"><table><thead><tr><th>Year</th><th class="r">Expense</th></tr></thead><tbody>${sbc.byYear.map(r => `<tr><td>${r.year}</td><td class="r">${money(r.amount, 0)}</td></tr>`).join('') || '<tr><td colspan="2" class="muted">No grants.</td></tr>'}</tbody></table></div>
    <div class="scroll"><table><thead><tr><th>Grant</th><th class="r">Fair value / option</th><th class="r">Total fair value</th><th class="r">Expensed so far</th><th class="r">Still to expense</th></tr></thead><tbody>${sbc.grants.map(g => `<tr><td>${esc(g.label)} (${holderName(g.holderId)})${g.fmvMissing ? ' <span class="muted">· no 409A, used exercise price</span>' : ''}</td><td class="r">${price(g.perOption)}</td><td class="r">${money(g.fairValue, 0)}</td><td class="r">${money(g.recognised, 0)}</td><td class="r">${money(g.remaining, 0)}</td></tr>`).join('')}</tbody></table></div></div></section>
  <section class="card scroll"><h2>ISO $100K rule</h2><p class="muted">Incentive stock options that first become exercisable for one person in one calendar year count as ISOs only up to $100,000 of value at grant, oldest grants first. The rest are treated as non-qualified options.</p>
    <table><thead><tr><th>Grant</th><th class="r">Value per share at grant</th><th class="r">ISO shares</th><th class="r">Treated as NSO</th></tr></thead><tbody>${iso.map(r => `<tr><td>${esc(r.label)} (${holderName(r.holderId)})</td><td class="r">${price(r.valuePerShare)}</td><td class="r">${num(r.isoShares)}</td><td class="r">${num(r.nsoShares)}</td></tr>`).join('') || '<tr><td colspan="4" class="muted">No ISO grants.</td></tr>'}</tbody></table></section>
  <section class="card scroll"><h2>Form 3921 data</h2>
    <form class="row" data-form="comp-input"><label class="asof">Tax year <input name="year" type="number" min="2000" max="2100" value="${comp.year}"></label></form>
    <p class="muted">One record per ISO exercise in the year, with what the form asks for. Employees must receive theirs by January 31.</p>
    <table><thead><tr><th>Employee</th><th>Grant</th><th>Grant date</th><th>Exercise date</th><th class="r">Exercise price</th><th class="r">409A value on exercise</th><th class="r">Shares</th></tr></thead><tbody>${f3921.map(r => `<tr><td>${holderName(r.holderId)}</td><td>${esc(r.grantLabel)}</td><td>${r.grantDate}</td><td>${r.exerciseDate}</td><td class="r">${price(r.exercisePrice)}</td><td class="r">${r.fmvOnExercise == null ? 'Missing' : price(r.fmvOnExercise)}</td><td class="r">${num(r.shares)}</td></tr>`).join('') || `<tr><td colspan="7" class="muted">No ISO exercises in ${comp.year}.</td></tr>`}</tbody></table></section>
  <section class="card scroll"><h2>QSBS tax break (estimate)</h2>
    <form class="grid-form" data-form="comp-input"><label>Company gross assets when shares were issued<input name="grossAssets" type="number" min="0" value="${comp.grossAssets}"></label><label class="check"><input type="checkbox" name="cCorp" ${comp.cCorp ? 'checked' : ''}> Company is a US C corporation</label></form>
    <p class="muted">Shares bought directly from the company can exclude gains from tax after a holding period: for shares issued after July 4, 2025, 50% after 3 years, 75% after 4 and 100% after 5 (up to $15M or 10× cost); earlier shares need 5 years (up to $10M or 10× cost). The active-business test isn't checked here. This is an estimate, not tax advice.</p>
    <table><thead><tr><th>Certificate</th><th>Holder</th><th>Issued</th><th class="r">Years held</th><th class="r">Gain excluded now</th><th>Full exclusion from</th><th class="r">Exclusion cap</th></tr></thead><tbody>${q.map(r => `<tr><td>${esc(r.label)}</td><td>${holderName(r.holderId)}</td><td>${r.date}</td><td class="r">${r.years.toFixed(1)}</td><td class="r">${r.companyOk ? pct(r.pctExcluded, 0) : 'Not eligible'}</td><td>${r.fullDate}</td><td class="r">${money(r.cap, 0)}</td></tr>`).join('') || '<tr><td colspan="7" class="muted">No certificates.</td></tr>'}</tbody></table></section>
  ${(() => {
    const r7 = rule701(data, st, { totalAssets: comp.totalAssets }); const dft = delawareFranchiseTax(data, st, { grossAssets: comp.totalAssets });
    return `<section class="card"><h2>Company figures for the checks below</h2><form class="grid-form" data-form="comp-input"><label>Total gross assets (latest balance sheet)<input name="totalAssets" type="number" min="0" value="${comp.totalAssets}"></label></form></section>
    <section class="card"><h2>Rule 701 limit on employee equity</h2>
    <p class="muted">Private companies can offer equity to employees, advisors and consultants without registering under Rule 701 if what is sold in any 12 months stays under the largest of $1 million, 15% of total assets, or 15% of the outstanding shares of the class. Options count at their total exercise price on the grant date. Above $10 million in 12 months, recipients must get financial statements and risk disclosures.</p>
    <div class="kpis">${kpi(`Granted since ${r7.since}`, money(r7.sold))}${kpi('Dollar limit', money(r7.dollarLimit))}${kpi('Shares granted', num(r7.shares))}${kpi('15% of outstanding common', num(r7.shareLimit))}</div>
    <p><span class="tag ${r7.withinLimit ? 'issued' : 'bad'}">${r7.withinLimit ? 'Within the Rule 701 limit' : 'Over the Rule 701 limit: talk to counsel'}</span> ${r7.disclosureNeeded ? '<span class="tag warn">Extra disclosure required (over $10M)</span>' : ''}</p></section>
    <section class="card"><h2>Delaware franchise tax (estimate)</h2>
    <p class="muted">Delaware's bill uses the authorized-shares method by default, which grows with every authorized share. Filing with the assumed-par-value method uses gross assets and issued shares instead and is usually far lower. Both are capped at $200,000; the annual report fee is $${dft.reportFee}. ${/delaware/i.test(data.company.state || '') ? '' : 'Your company is not marked as a Delaware corporation in settings.'}</p>
    <div class="kpis">${kpi('Authorized shares', num(dft.authorized))}${kpi('Issued shares', num(dft.issued))}${kpi('Authorized-shares method', money(dft.byShares))}${kpi('Assumed-par-value method', dft.byPar == null ? 'Enter gross assets' : money(dft.byPar))}${kpi('Lower amount due', money(dft.due))}</div>
    ${dft.assumedPar != null ? `<p class="muted">Assumed par = gross assets ÷ issued shares = ${price(dft.assumedPar)}; assumed par value capital ${money(dft.capital)} → $400 per $1 million or part.</p>` : ''}
    <p class="muted">Due March 1 each year with the annual report. See <a href="#/deadlines">Deadlines</a>.</p></section>`;
  })()}`;
}

// Documents: printable certificates, grant notices, board consents, SAFE summaries, Form 3921
// statements and corporate records, all generated from the ledger; plus saved agreements.
const docState = { minutesYear: new Date().getFullYear() };
function documents() {
  const st = deriveState(data, ui.asOf);
  const f3921 = form3921(data, comp.year);
  const saved = [...(data.documents || [])].sort((a, b) => (b.created || '').localeCompare(a.created || ''));
  const btn = (kind, id, label = 'Open') => `<button class="btn small" data-act="doc" data-kind="${kind}" data-id="${id}">${label}</button>`;
  // Latest envelope for a record, shown as a status pill in its row.
  const sigOf = (kind, id, docId) => sigCell(kind, id, docId);
  const withSig = (sendItems, kind, id, docId) => { const m = sigMenu(kind, id, docId); return sendItems + (m ? (sendItems ? '<div class="menu-sep"></div>' : '') + m : ''); };
  const sendBtn = signSendBtn;
  const inbox = uploadInbox(), waiting = waitingUploads(portalLoaded).length > 0; // files to review go to the top
  return `<div class="head"><h1>Documents</h1>${asOfBar()}</div>
  ${waiting ? inbox : ''}
  <p class="muted">Every document is generated from your records when you open it, so it always matches the ledger. Each opens in a new tab ready to print or save as PDF. They're drafts for your lawyer to review.</p>
  ${splitView('documents', `<section class="card"><h2>Company records</h2><ul class="steps">
    <li><b>Certificate of incumbency</b><span class="muted">Officers, directors and stockholders of record as of ${ui.asOf}. Banks and counterparties often ask for this.</span><span>${btn('incumbency', '')}</span></li>
    <li><b>Annual stockholder meeting minutes</b><span class="muted">Pre-filled with the year's equity activity for ratification.</span><form class="row" data-form="doc-minutes"><label class="asof">Year <input name="year" type="number" min="2000" max="2100" value="${docState.minutesYear}"></label><button class="btn small">Open</button></form></li>
    <li><b>Spreadsheets</b><span class="muted">Ownership table, stakeholder list and the full transaction ledger.</span><span class="row"><button class="btn small" data-act="csv">Ownership (CSV)</button><button class="btn small" data-act="sh-csv">Stakeholders (CSV)</button><button class="btn small" data-act="ledger-csv">Ledger (CSV)</button></span></li>
  </ul></section>
  <section class="card scroll"><h2>Share certificates</h2>${st.certs.length ? `<table><thead><tr><th>Certificate</th><th>Holder</th><th>Class</th><th class="r">Shares</th><th>Issued</th><th></th></tr></thead><tbody>${st.certs.map(c => `<tr><td>${esc(c.label)}</td><td>${holderName(c.holderId)}</td><td>${clsName(c.classId)}</td><td class="r">${num(c.shares)}</td><td>${c.date}</td><td>${btn('cert', c.id, 'Print certificate')}</td></tr>`).join('')}</tbody></table>` : '<p class="muted">No certificates outstanding.</p>'}</section>
  <section class="card scroll"><h2>Option grant notices</h2>${st.grants.length ? `<table><thead><tr><th>Grant</th><th>Holder</th><th>Type</th><th class="r">Options</th><th>Granted</th><th></th></tr></thead><tbody>${st.grants.map(g => `<tr><td>${esc(g.label)}</td><td>${holderName(g.holderId)}</td><td>${esc(g.optionType)}</td><td class="r">${num(g.shares)}</td><td>${g.date}</td><td>${btn('grant', g.id, 'Grant notice')}</td></tr>`).join('')}</tbody></table>` : '<p class="muted">No grants.</p>'}</section>
  <section class="card scroll"><h2>SAFEs &amp; notes</h2>${st.safes.length ? `<table><thead><tr><th>Instrument</th><th>Investor</th><th class="r">Amount</th><th>Status</th><th>Signature</th><th><span class="sr">Actions</span></th></tr></thead><tbody>${st.safes.map(s => `<tr><td>${esc(s.label)}</td><td>${holderName(s.holderId)}</td><td class="r">${money(s.amount)}</td><td>${s.status}</td><td>${sigOf('safe', s.id)}</td><td>${btn('safe', s.id, 'Terms summary')} ${sendBtn('safe', s.id, s.id)} ${rowMenu(s.label, withSig(sendBtn('safe', s.id, s.id, true), 'safe', s.id))}</td></tr>`).join('')}</tbody></table>` : '<p class="muted">None recorded.</p>'}</section>
  <section class="card scroll"><h2>Board consents</h2>${drafts().length ? `<table><thead><tr><th>Draft set</th><th>Status</th><th class="r">Rows</th><th></th></tr></thead><tbody>${drafts().map(s => `<tr><td><a href="#/draft/${s.id}">${esc(s.name)}</a></td><td><span class="tag ${s.status}">${DRAFT_STATUS[s.status]}</span></td><td class="r">${s.rows.length}</td><td>${s.rows.length ? btn('consent', s.id, 'Board consent') : ''}</td></tr>`).join('')}</tbody></table>` : '<p class="muted">Board consents are generated for each draft set on <a href="#/issue">Issue equity</a>.</p>'}</section>
  <section class="card scroll"><h2>Form 3921 statements</h2>
    <form class="row" data-form="comp-input"><label class="asof">Tax year <input name="year" type="number" min="2000" max="2100" value="${comp.year}"></label>${f3921.length ? '<button type="button" class="btn small" data-act="f3921-csv">All rows (CSV)</button>' : ''}</form>
    ${f3921.length ? `<table><thead><tr><th>Employee</th><th>Grant</th><th>Exercised</th><th class="r">Shares</th><th></th></tr></thead><tbody>${f3921.map((r, i) => `<tr><td>${holderName(r.holderId)}</td><td>${esc(r.grantLabel)}</td><td>${r.exerciseDate}</td><td class="r">${num(r.shares)}</td><td>${btn('3921', i, 'Employee statement')}</td></tr>`).join('')}</tbody></table>` : `<p class="muted">No ISO exercises in ${comp.year}.</p>`}</section>
  <section class="card scroll"><h2>Your agreements</h2>${saved.length ? `<table><thead><tr><th>Document</th><th>Template</th><th>Created</th><th>Signature</th><th><span class="sr">Actions</span></th></tr></thead><tbody>${saved.map(d => `<tr${selAttrs(d.id)}><td>${esc(d.title)}</td><td>${esc(TEMPLATES.find(t => t.id === d.templateId)?.name || '')}</td><td>${(d.created || '').slice(0, 10)}</td><td>${sigOf('template', d.id, d.templateId)}</td><td>${btn('saved', d.id)} ${sendBtn('template', d.templateId, d.id)} ${rowMenu(d.title, `${withSig(sendBtn('template', d.templateId, d.id, true), 'template', d.id, d.templateId)}<a class="menu-item" role="menuitem" href="#/template/${d.templateId}?doc=${d.id}">Edit terms</a><div class="menu-sep"></div><button type="button" class="menu-item danger" role="menuitem" data-act="doc-del" data-id="${d.id}">Delete</button>`)}</td></tr>`).join('')}</tbody></table>` : '<p class="muted">Agreements you create from <a href="#/templates">templates</a> are kept here.</p>'}</section>
  ${waiting ? '' : inbox}
  ${uploadsSection()}
  ${signaturesSection()}`)}`;
}

// Agreement templates: a catalogue by category; each fills the company and a stakeholder in.
function templates() {
  const cats = [...new Set(TEMPLATES.map(t => t.category))];
  const cat = query().get('category') || '';
  const list = TEMPLATES.filter(t => !cat || t.category === cat);
  return `<div class="head"><h1>Agreement templates</h1><a class="btn" href="#/documents">Your documents</a></div>
  <p class="muted">Pick a template, choose the other party from your stakeholders and set the key terms. The draft is filled in from your records and saved under Documents. Plain-language first drafts: have a lawyer review before signing.</p>
  <nav class="tabs" aria-label="Categories"><a href="#/templates" class="${cat ? '' : 'on'}">All</a>${cats.map(c => `<a href="#/templates?category=${encodeURIComponent(c)}" class="${c === cat ? 'on' : ''}">${esc(c)}</a>`).join('')}</nav>
  <div class="kpis">${list.map(t => `<a class="kpi tpl" href="#/template/${t.id}"><span>${esc(t.category)}</span><b>${esc(t.name)}</b><small class="muted">${esc(t.blurb)}</small></a>`).join('')}</div>
  <p class="muted">Equity documents for what's already on record (certificates, grant notices, board consents, SAFE summaries, Form 3921) are on <a href="#/documents">Documents</a>.</p>`;
}
function templateView(id) {
  const t = TEMPLATES.find(x => x.id === id); if (!t) return '<p>Template not found. <a href="#/templates">All templates</a></p>';
  const docId = query().get('doc'); const existing = (data.documents || []).find(d => d.id === docId);
  // ?tx= (the Prepare 83(b) button) starts the election from an issuance in the ledger
  const prep = id === 'election83b' && (existing?.values?.txId || query().get('tx')) ? prepareElection(data, existing?.values?.txId || query().get('tx'), ui.asOf) : null;
  if (id === 'election83b' && !existing && query().get('tx') && !prep) return '<p>An election can no longer be prepared for this issuance: its deadline has passed, or it is already recorded. <a href="#/manage?tab=83b">83(b) elections</a></p>';
  const v = existing ? existing.values : prep ? prep.values : {};
  const field = (f) => {
    const val = v[f.name] ?? f.value ?? (f.type === 'date' ? today() : '');
    if (f.type === 'party') return `<label>${esc(f.label)}<select name="${f.name}" required><option value="">Choose…</option>${data.stakeholders.map(s => `<option value="${s.id}" ${s.id === val ? 'selected' : ''}>${esc(s.name)}</option>`).join('')}</select></label>`;
    if (f.type === 'class') return `<label>${esc(f.label)}<select name="${f.name}">${data.classes.map(c => `<option value="${c.id}" ${c.id === val ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}</select></label>`;
    if (f.type === 'select') return `<label>${esc(f.label)}<select name="${f.name}">${f.options.map(o => `<option ${o === val ? 'selected' : ''}>${esc(o)}</option>`).join('')}</select></label>`;
    return `<label${prep && f.name === 'restrictions' ? ' style="grid-column: 1 / -1"' : ''}>${esc(f.label)}<input name="${f.name}" type="${f.type === 'number' ? 'number' : f.type === 'date' ? 'date' : 'text'}" ${f.type === 'number' ? 'step="any" min="0"' : ''} value="${esc(val)}" required></label>`;
  };
  return `<div class="head"><h1>${esc(t.name)}</h1><span class="tag">${esc(t.category)}</span></div>
  <p class="muted"><a href="#/templates">‹ All templates</a> · ${esc(t.blurb)}</p>
  ${prep ? `<section class="card"><h2>Check before you create it</h2><p>${existing ? 'Compare the form with the signed agreement.' : 'Filled in from the ledger. Compare it with the signed agreement.'} Once it is mailed, the election generally can't be undone.</p><ul>${prep.notes.map(x => `<li>${esc(x)}</li>`).join('')}</ul></section>` : ''}
  <section class="card"><form class="grid-form" data-form="tpl" data-id="${t.id}" data-doc="${existing ? existing.id : ''}">${v.txId ? `<input type="hidden" name="txId" value="${esc(v.txId)}">` : ''}${t.fields.map(field).join('')}<button class="btn primary">${existing ? 'Save and open' : 'Create and open'}</button></form>
  ${data.stakeholders.length ? '' : '<p class="muted">Add the other party on <a href="#/stakeholders">Stakeholders</a> first.</p>'}</section>`;
}

// Deadlines: filings and dates worked out from the records, plus your own reminders.
const AGENT_TAG = { active: 'active', 'renewing soon': 'warn', lapsed: 'bad', missing: 'draft' };
const AGENT_STATUS = { active: 'Active', 'renewing soon': 'Renews soon', lapsed: 'Lapsed', missing: 'Not set' };
const DISSOLVE_STEPS = [
  ['board', 'Board approves dissolution', 'A board resolution recommending dissolution to the stockholders.', 'consents'],
  ['holders', 'Stockholders approve', 'A majority of the voting shares, by written consent or at a meeting.', 'consents'],
  ['taxes', 'Pay final franchise tax and file the last annual report', 'The state will not accept a dissolution while taxes or reports are outstanding.', 'compliance'],
  ['certificate', 'File the certificate of dissolution', 'Filed with the state of incorporation; the company then exists only to wind up.', 'documents'],
  ['creditors', 'Notify creditors and settle debts', 'Pay or set aside what is owed before anything goes to stockholders.', 'ledger'],
  ['distribute', 'Distribute what is left', 'By the liquidation preferences in the charter, as the exit payout shows.', 'waterfall'],
  ['final', 'Final tax returns and close accounts', 'Mark the federal return "final", cancel the EIN accounts, close the bank account and end the registered agent plan.', 'entity'],
];
// "Fill from a document" on a company profile form (fillFromDoc.js); editors only
const fillBtn = (kind) => storeCanWrite() ? `<button type="button" class="btn ghost" data-act="fill-doc" data-kind="${kind}" title="Read a document and put its values in this form">Fill from a document</button>` : '';
function entityView() {
  const c = data.company, p = entityProfile(data, ui.asOf), a = c.agent || {};
  const edit = query().get('edit');
  const row = (l, v) => `<tr><th>${l}</th><td>${v ? esc(v) : '<span class="muted">Not set</span>'}${v ? ` <button class="btn ghost small" data-act="copy-val" data-v="${esc(v)}">Copy</button>` : ''}</td></tr>`;
  const dz = c.dissolution || {};
  const doneN = DISSOLVE_STEPS.filter(s => dz[s[0]]).length;
  return `<div class="head"><h1>Company profile</h1>${asOfBar()}</div>
  <p class="muted">The legal record of the company: who and where it is, the registered agent that receives official notices, the yearly state filings that keep it in good standing, and the steps to close it down. <span id="copied" class="muted"></span></p>
  <div class="kpis">${kpi('Good standing', p.goodStanding ? 'Yes' : 'At risk')}${kpi('Registered agent', AGENT_STATUS[p.agent.status])}${kpi('Agent plan renews', p.agent.renewsOn || '—')}${kpi('Incorporation anniversary', p.anniversary || '—')}</div>
  <section class="card"><div class="row between"><h2>Details</h2>${edit === 'details' ? '' : `<a class="btn small" href="${withQuery('entity', { edit: 'details' })}">Edit</a>`}</div>
  ${edit === 'details' ? `<form class="grid-form" data-form="entity"><label>Legal name<input name="name" value="${esc(c.name)}" required></label><label>Entity type<select name="entityType">${['C corporation', 'S corporation', 'LLC', 'Public benefit corporation'].map(t => `<option ${(c.entityType || 'C corporation') === t ? 'selected' : ''}>${t}</option>`).join('')}</select></label><label>State of incorporation<input name="state" value="${esc(c.state)}"></label><label>State file number<input name="fileNumber" value="${esc(c.fileNumber || '')}"></label><label>Incorporated<input name="incorporated" type="date" value="${c.incorporated || ''}"></label><label>Federal tax ID (EIN)<input name="ein" value="${esc(c.ein || '')}" placeholder="12-3456789"></label><label>Representative<input name="representative" value="${esc(c.representative || '')}"></label><label>Company phone<input name="phone" value="${esc(c.phone || '')}"></label><label>Company address<input name="address" value="${esc(c.address || '')}"></label><button class="btn primary">Save</button> <a class="btn ghost" href="#/entity">Cancel</a> ${fillBtn('company')}</form>`
  : `<table class="kv"><tbody>${row('Legal name', c.name)}${row('Entity type', `${c.state ? c.state + ' ' : ''}${c.entityType || 'C corporation'}`)}${row('State file number', c.fileNumber)}${row('Incorporated', c.incorporated)}${row('Federal tax ID (EIN)', c.ein ? maskEin(c.ein) : '')}${row('Tax classification', c.taxForm)}${row('Representative', c.representative)}${row('Company phone', c.phone)}${row('Company address', c.address)}</tbody></table>`}</section>
  <section class="card"><div class="row between"><h2>Registered agent <span class="tag ${AGENT_TAG[p.agent.status]}">${AGENT_STATUS[p.agent.status]}</span></h2>${edit === 'agent' ? '' : `<a class="btn small" href="${withQuery('entity', { edit: 'agent' })}">Manage</a>`}</div>
  <p class="muted">A registered agent with an address in the state of incorporation receives lawsuits and government notices and forwards them to the representative. Without one the company falls out of good standing.${p.agent.renewsOn ? ` The plan renews automatically each year 28 days before the incorporation anniversary; next on ${p.agent.renewsOn}.` : ''}</p>
  ${edit === 'agent' ? `<form class="grid-form" data-form="agent"><label>Agent name<input name="name" value="${esc(a.name || '')}"></label><label>Agent address<input name="address" value="${esc(a.address || '')}"></label><label>Plan paid through<input name="through" type="date" value="${a.through || ''}"></label><button class="btn primary">Save</button> <a class="btn ghost" href="#/entity">Cancel</a> ${fillBtn('agent')}</form>`
  : `<table class="kv"><tbody>${row('Agent name', a.name)}${row('Agent address', a.address)}<tr><th>Plan paid through</th><td>${a.through || '<span class="muted">Not set</span>'}</td></tr></tbody></table>`}</section>
  <section class="card"><h2>Good standing</h2><ul class="issues">${p.checks.map(x => `<li><span class="tag ${x.ok ? 'ok' : x.required ? 'bad' : 'warn'}">${x.ok ? 'OK' : x.required ? 'Fix' : 'Check'}</span> <b>${esc(x.label)}</b>${x.required ? '' : ' <span class="muted">(recommended)</span>'}<br><span class="muted">${esc(x.detail)}</span></li>`).join('')}</ul></section>
  <section class="card"><h2>Annual reports</h2>
  ${/delaware/i.test(c.state || '') ? '' : '<p class="muted">Annual-report tracking follows Delaware rules (report and franchise tax due March 1 for the year before). Set the state of incorporation to Delaware to use it.</p>'}
  <div class="scroll"><table><thead><tr><th>Report year</th><th>Due</th><th>Filed on</th><th class="r">Amount paid</th><th></th></tr></thead><tbody>
  ${p.reports.map(r => { const f = (c.filings || []).find(x => +x.year === r.year); return `<tr><td>${r.year}</td><td>${r.due}</td><td>${f ? f.filedOn : '<span class="tag due">Not filed</span>'}</td><td class="r">${f && f.amount ? money(f.amount) : ''}</td><td>${f ? `<button class="btn ghost small" data-act="filing-del" data-id="${f.id}">Remove</button>` : ''}</td></tr>`; }).join('') || '<tr><td colspan="5" class="muted">No report is due yet. The first is due March 1 of the year after incorporation.</td></tr>'}
  </tbody></table></div>
  <form class="grid-form" data-form="filing"><label>Report year<input name="year" type="number" value="${+ui.asOf.slice(0, 4) - 1}" required></label><label>Filed on<input name="filedOn" type="date" value="${today()}" required></label><label>Amount paid<input name="amount" type="number" step="0.01" min="0"></label><button class="btn">Record filing</button></form></section>
  <section class="card"><h2>Dissolve the company</h2>${protectiveNote(deriveState(data, ui.asOf), ['dissolve'])}<p class="muted">The usual order of steps to close a corporation. Tick each one as it is done; nothing is filed from here. ${doneN}/${DISSOLVE_STEPS.length} done.</p>
  <ol class="steps">${DISSOLVE_STEPS.map(([id, t, d, link]) => `<li><label><input type="checkbox" data-dissolve="${id}" ${dz[id] ? 'checked' : ''}> <b>${t}</b></label><br><span class="muted">${d}</span> <a href="#/${link}">Open</a></li>`).join('')}</ol></section>`;
}

// A notice where an action needs the preferred holders' approval under the protective provisions.
function protectiveNote(st, keys) {
  const p = protectiveProvisions(data, st);
  const hit = keys.filter(k => p.applies(k));
  if (!hit.length) return '';
  const label = Object.fromEntries(PROTECTIVE_ACTIONS);
  return `<p class="notice">Needs preferred approval (${p.threshold === 50 ? 'more than half' : 'at least ' + p.threshold + '%'} of preferred votes): ${hit.map(k => esc(label[k].toLowerCase())).join('; ')}. Smallest group that can approve: ${p.coalition.map(r => holderName(r.holderId)).join(', ') || '—'}.${p.vetoes.length ? ` Can block alone: ${p.vetoes.map(r => holderName(r.holderId)).join(', ')}.` : ''} <a href="#/rights">Protective provisions</a></p>`;
}
function protectiveSection(st) {
  const p = protectiveProvisions(data, st);
  return `<section class="card"><h2>Protective provisions</h2>
  <p class="muted">The charter usually lists actions the company can't take without the preferred holders' approval, voting together as converted. Pick the actions your charter covers and the approval it needs.</p>
  <form data-form="protective"><div class="grid-form"><label>Approval needed<select name="threshold">${[[50, 'More than half'], [60, 'At least 60%'], [66.67, 'At least two thirds'], [75, 'At least 75%']].map(([v, l]) => `<option value="${v}" ${+p.threshold === v ? 'selected' : ''}>${l}</option>`).join('')}</select></label></div>
  <ul class="checks">${PROTECTIVE_ACTIONS.map(([k, l]) => `<li><label class="check"><input type="checkbox" name="actions" value="${k}" ${p.terms.actions.includes(k) ? 'checked' : ''}> ${esc(l)}</label></li>`).join('')}</ul>
  <button class="btn">Save provisions</button></form>
  ${p.total ? `<div class="kpis">${kpi('Preferred votes', num(p.total))}${kpi('Fewest holders to approve', p.coalition.length || '—')}${kpi('Can block alone', p.vetoes.length)}</div>
  <div class="scroll"><table><thead><tr><th>Preferred holder</th><th class="r">Votes (as converted)</th><th class="r">Share of preferred vote</th><th>In smallest approving group</th><th>Can block alone</th></tr></thead><tbody>${p.rows.map(r => `<tr><td>${holderName(r.holderId)}</td><td class="r">${num(r.votes)}</td><td class="r">${pct(r.pct)}</td><td>${p.coalition.some(x => x.holderId === r.holderId) ? 'Yes' : '—'}</td><td>${p.vetoes.some(x => x.holderId === r.holderId) ? '<span class="tag warn">Yes</span>' : '—'}</td></tr>`).join('')}</tbody></table></div>
  <p class="muted">These approvals are flagged on Model a round, the option pool increase, Board of directors, Exit payout and dissolution.</p>` : '<p class="muted">No one holds voting preferred shares yet, so no approval is needed.</p>'}</section>`;
}

// Board of directors: seats, who elects each one, and who could fill them alone.
function boardView() {
  const st = deriveState(data, ui.asOf);
  const b = boardComposition(data, st);
  const groupOpts = (sel) => [...Object.entries(BOARD_GROUPS), ...data.classes.map(c => [c.id, `${c.name} holders`])].map(([v, l]) => `<option value="${v}" ${v === sel ? 'selected' : ''}>${esc(l)}</option>`).join('');
  const people = (sel) => `<option value="">Vacant</option>${data.stakeholders.filter(s => s.type !== 'entity').map(s => `<option value="${s.id}" ${s.id === sel ? 'selected' : ''}>${esc(s.name)}</option>`).join('')}`;
  const consentDiff = b.checks.find(c => c.notOnConsents);
  return `<div class="head"><h1>Board of directors</h1>${asOfBar()}</div>
  <p class="muted">The charter and voting agreement usually say which group of stockholders elects each seat, for example "the holders of Series A elect one director". Each seat below is elected by the votes of one group; a holder with more than half of that group's votes fills it on their own.</p>
  <div class="kpis">${kpi('Seats', b.size)}${kpi('Filled', b.filled)}${kpi('Investor seats', b.investorSeats)}${kpi('Needed for a majority', b.size ? b.majority : '—')}${kpi('Controls the board alone', b.dominant ? holderName(b.dominant) : 'No one')}</div>
  ${b.checks.length ? `<section class="card"><ul class="issues">${b.checks.map(c => `<li class="${c.level}">${esc(c.text)}${c.notOnConsents ? ` ${c.notOnConsents.length ? 'Seated but not on consents: ' + c.notOnConsents.map(holderName).join(', ') + '. ' : ''}${c.notSeated.length ? 'On consents but not seated: ' + c.notSeated.map(holderName).join(', ') + '.' : ''}` : ''}</li>`).join('')}</ul>${consentDiff ? '<button class="btn" data-act="board-sync">Use the seated directors for board consents</button>' : ''}</section>` : ''}
  <section class="card scroll"><h2>Seats</h2>${b.seats.length ? `<div class="seat-list">${b.seats.map(s => `<form class="grid-form seat" data-form="board-seat" data-id="${s.id}">
    <label>Seat<input name="label" value="${esc(s.label)}"></label>
    <label>Elected by<select name="electedBy">${groupOpts(s.electedBy)}</select></label>
    <label>Director<select name="directorId">${people(s.directorId)}</select></label>
    <label>Since<input name="since" type="date" value="${s.since || ''}"></label>
    <div class="seat-info"><span class="muted">Largest voter in that group</span><span>${s.top ? `${holderName(s.top.holderId)} ${pct(s.top.pct)}${s.controller ? ' <span class="tag issued">decides</span>' : ''}` : 'No voting shares'}</span></div>
    <div class="row"><button class="btn small">Save</button><button type="button" class="btn ghost small" data-act="board-del" data-id="${s.id}">Remove</button></div></form>`).join('')}</div>` : '<p class="muted">No seats yet. Add the seats your charter or voting agreement sets out.</p>'}
    ${protectiveNote(st, ['board'])}<details ${b.seats.length ? '' : 'open'}><summary>Add a seat</summary><form class="grid-form" data-form="board-add">
      <label>Seat name<input name="label" required placeholder="Series A director"></label>
      <label>Elected by<select name="electedBy">${groupOpts('common')}</select></label>
      <label>Director<select name="directorId">${people('')}</select></label>
      <label>Since<input name="since" type="date" value="${ui.asOf}"></label>
      <button class="btn primary">Add seat</button></form></details></section>
  ${b.groups.length ? `<section class="card scroll"><h2>Seats by electing group</h2><table><thead><tr><th>Group</th><th class="r">Seats</th><th class="r">Filled</th></tr></thead><tbody>${b.groups.map(g => `<tr><td>${esc(g.group)}</td><td class="r">${g.seats}</td><td class="r">${g.filled}</td></tr>`).join('')}</tbody></table></section>` : ''}
  <p class="muted">Board consents are signed by the directors listed under <a href="#/consents">Consents</a>. Voting power by holder and class is on <a href="#/voting">Voting power</a>.</p>`;
}

// Investor rights: who is a major investor, which rights each class grants, and the reports that
// information rights oblige the company to send.
const INFO_STATUS = { sent: ['issued', 'Sent'], 'sent late': ['warn', 'Sent late'], due: ['due', 'Due'], overdue: ['overdue', 'Overdue'] };
function rightsView() {
  const st = deriveState(data, ui.asOf);
  const mi = majorInvestors(data, st);
  const prefs = data.classes.filter(c => c.kind === 'preferred');
  const anyRights = prefs.some(c => c.proRata || c.infoRights);
  const reps = infoReports(data, ui.asOf);
  const terms = { ...INFO_TERMS, ...(data.company.infoTerms || {}) };
  const next = reps.find(r => !r.sentOn && r.due >= ui.asOf);
  const shown = reps.filter(r => r.due >= addMonths(ui.asOf, -18));
  const yn = (b) => b ? 'Yes' : '—';
  return `<div class="head"><h1>Investor rights</h1>${asOfBar()}</div>
  <p class="muted">An investors' rights agreement usually gives preferred holders, or only "major investors" above a minimum holding, a right to buy into later rounds (pro-rata) and a right to receive financial statements (information rights). Set which classes carry them, and the minimum, under <a href="#/settings">Share classes &amp; plans</a>.</p>
  <div class="kpis">${kpi('Preferred holders', mi.length)}${kpi('Major investors', mi.filter(x => x.major).length)}${kpi('With information rights', mi.filter(x => x.info).length)}${kpi('Next report due', next ? next.due : '—')}${kpi('Overdue reports', reps.filter(r => r.status === 'overdue').length)}</div>
  <section class="card scroll"><h2>Rights by class</h2>${prefs.length ? `<table><thead><tr><th>Class</th><th>Pro-rata</th><th>Information</th><th class="r">Major investor minimum</th></tr></thead><tbody>${prefs.map(c => `<tr><td>${esc(c.name)}</td><td>${yn(c.proRata)}</td><td>${yn(c.infoRights)}</td><td class="r">${(c.proRata || c.infoRights) ? (+c.majorInvestorMin ? num(c.majorInvestorMin) + ' shares' : 'Every holder') : '—'}</td></tr>`).join('')}</tbody></table>${anyRights ? '' : '<p class="muted">No class carries investor rights yet.</p>'}` : '<p class="muted">No preferred classes yet.</p>'}</section>
  <section class="card scroll"><h2>Preferred holders</h2>${mi.length ? `<table><thead><tr><th>Holder</th><th>Classes</th><th class="r">Preferred shares</th><th class="r">As converted</th><th class="r">Fully diluted %</th><th>Major investor</th><th>Pro-rata</th><th>Information</th></tr></thead><tbody>${mi.map(x => `<tr><td>${holderName(x.holderId)}</td><td>${esc(x.classes.join(', '))}</td><td class="r">${num(x.prefShares)}</td><td class="r">${num(x.asConverted)}</td><td class="r">${pct(x.pctFD)}</td><td>${x.major ? '<span class="tag issued">Yes</span>' : (Number.isFinite(x.shortBy) && x.shortBy > 0 ? `No <small class="muted">(${num(x.shortBy)} short)</small>` : 'No')}</td><td>${yn(x.proRata)}</td><td>${yn(x.info)}</td></tr>`).join('')}</tbody></table>` : '<p class="muted">No one holds preferred shares yet.</p>'}</section>
  ${protectiveSection(st)}
  <section class="card"><h2>Reporting terms</h2><form class="grid-form" data-form="info-terms">
    <label>Annual financials due (days after year end)<input name="annualDays" type="number" min="1" value="${terms.annualDays}"></label>
    <label>Quarterly financials due (days after quarter end)<input name="quarterlyDays" type="number" min="1" value="${terms.quarterlyDays}"></label>
    <label class="check"><input name="budget" type="checkbox" ${terms.budget ? 'checked' : ''}> Send next year's budget 30 days before year end</label>
    <button class="btn">Save terms</button></form>
    <p class="muted">Defaults follow common investors' rights agreements: annual statements within 120 days, quarterly statements within 45 days of each of the first three quarters. The fiscal year is the calendar year.</p></section>
  <section class="card scroll"><h2>Reporting calendar</h2>${shown.length ? `<table><thead><tr><th>Due</th><th>Report</th><th>Status</th><th>Sent</th></tr></thead><tbody>${shown.map(r => { const [cls, label] = INFO_STATUS[r.status]; return `<tr><td>${r.due}</td><td>${esc(r.title)}</td><td><span class="tag ${cls}">${label}</span></td><td>${r.sentOn ? `${r.sentOn} <button class="btn ghost small" data-act="info-unsend" data-id="${r.key}">Undo</button>` : `<form class="inline" data-form="info-sent" data-id="${r.key}"><input name="date" type="date" value="${ui.asOf}"> <button class="btn small">Mark sent</button></form>`}</td></tr>`; }).join('')}</tbody></table>
    <p class="muted">Unsent reports also appear on <a href="#/deadlines">Deadlines</a>. Write and share the update itself on <a href="#/updates">Investor updates</a>.</p>` : `<p class="muted">${prefs.some(c => c.infoRights) ? 'No reports are due yet: the calendar starts when shares of a class with information rights are first issued.' : 'Turn on information rights for a preferred class to build the reporting calendar.'}</p>`}</section>`;
}

function deadlinesView() {
  const st = deriveState(data, ui.asOf);
  const list = [...deadlines(data, st, { from: ui.asOf, months: 12 }), ...valuationAlerts(data, st, { asOf: ui.asOf }).filter(a => a.kind.startsWith('material') && a.date).map(a => ({ date: a.date, title: 'Material event since the last recorded value', detail: a.text, link: 'valuation', kind: 'tax', overdue: a.date < ui.asOf }))].sort((x, y) => x.date.localeCompare(y.date));
  const KIND = { filing: 'Filing', tax: 'Tax', finance: 'Financing', people: 'People', investor: 'Investors', task: 'Your task' };
  const mine = [...(data.tasks || [])].sort((a, b) => a.date.localeCompare(b.date));
  return `<div class="head"><h1>Deadlines</h1>${asOfBar()}</div>
  <p class="muted">Worked out from your records for the 12 months after the "as of" date (and the 60 days before it): state annual reports and franchise tax, SEC Form D after each first sale, Form 3921 for ISO exercises, 409A renewals, note maturities, cliffs, exercise windows after someone leaves, and option expirations.</p>
  <div class="kpis">${kpi('Overdue', list.filter(d => d.overdue).length)}${kpi('Next 30 days', list.filter(d => !d.overdue && d.date <= addMonths(ui.asOf, 1)).length)}${kpi('Next 12 months', list.filter(d => !d.overdue).length)}</div>
  <section class="card scroll"><table><thead><tr><th>Due</th><th>Type</th><th>What</th><th></th></tr></thead><tbody>
  ${list.map(d => `<tr class="${d.overdue ? '' : ''}"><td>${d.date}${d.overdue ? ' <span class="tag overdue">Overdue</span>' : ''}</td><td>${KIND[d.kind] || d.kind}</td><td><b>${esc(d.title)}</b><br><span class="muted">${esc(d.detail)}</span></td><td><a href="#/${d.link}">Open</a></td></tr>`).join('') || '<tr><td colspan="4" class="muted">Nothing due in this window.</td></tr>'}
  </tbody></table></section>
  <section class="card"><h2>Your reminders</h2><form class="grid-form" data-form="task-add"><label>What<input name="title" required placeholder="e.g. Annual stockholder meeting"></label><label>Due<input name="date" type="date" value="${today()}" required></label><button class="btn primary">Add reminder</button></form>
  ${mine.length ? `<ul class="issues">${mine.map(t => `<li>${t.date} · ${t.done ? `<s>${esc(t.title)}</s>` : esc(t.title)} <button class="btn small" data-act="task-done" data-id="${t.id}">${t.done ? 'Reopen' : 'Done'}</button> <button class="btn ghost small" data-act="task-del" data-id="${t.id}">Remove</button></li>`).join('')}</ul>` : ''}</section>`;
}

// The valuation workbench lives in valuationUi.js; this gives it the page's helpers.
function valCtx() {
  return { data, user, asOf: ui.asOf, today, asOfBar, save, render: () => render(), toast, sure, openModal: (o) => openModal({ root: app, ...o }), closeOverlays, showHtml, downloadBytes };
}
function valuation() { return valuationPage(valCtx()); }
function downloadBytes(name, bytes, type) {
  const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([bytes], { type })); a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  toast(`Downloaded ${name}`, 'info');
}

function settings() {
  const st = deriveState(data, ui.asOf);
  return `<div class="head"><h1>Share classes &amp; plans</h1></div>
  <section class="card"><h2>Company</h2><form class="grid-form" data-form="company"><label>Legal name<input name="name" value="${esc(data.company.name)}"></label><label>State of incorporation<input name="state" value="${esc(data.company.state)}"></label><label>Incorporated<input name="incorporated" type="date" value="${data.company.incorporated}"></label><label>Federal tax ID (EIN)<input name="ein" value="${esc(data.company.ein)}" placeholder="12-3456789"></label><label>Company address<input name="address" value="${esc(data.company.address)}"></label><button class="btn">Save</button> ${fillBtn('company')}</form>
  <p class="muted">The tax ID and address appear on Form 3921 statements and other documents.</p></section>
  <section class="card"><h2>Share classes</h2><table><thead><tr><th>Name</th><th>Kind</th><th class="r">Authorized</th><th class="r">Issue price</th><th class="r">Liq. pref</th><th>Participation</th><th class="r">Seniority</th><th class="r">Conversion</th><th>Votes</th><th>Investor rights</th></tr></thead><tbody>
  ${data.classes.map(c => `<tr><td>${esc(c.name)}</td><td>${c.kind}</td><td class="r">${num(c.authorized)}</td><td class="r">${price(c.issuePrice)}</td><td class="r">${c.kind === 'preferred' ? c.liqPref + 'x' : '—'}</td><td>${c.kind === 'preferred' ? (c.participating ? 'Yes' + (c.participationCap ? `, cap ${c.participationCap}x` : '') : 'No') : '—'}</td><td class="r">${c.seniority}</td><td class="r">${c.conversionRatio}:1</td><td><button class="btn small" data-act="cls-vote" data-id="${c.id}" title="Switch whether this class votes on shareholder consents">${c.voting === false ? 'Non-voting' : 'Voting'}</button></td><td>${c.kind === 'preferred' ? `<form class="inline" data-form="cls-pr" data-id="${c.id}"><label class="check"><input type="checkbox" name="proRata" ${c.proRata ? 'checked' : ''}> Pro-rata</label> <label class="check"><input type="checkbox" name="infoRights" ${c.infoRights ? 'checked' : ''}> Information</label> <label>Major investor min. shares <input name="min" type="number" min="0" value="${+c.majorInvestorMin || 0}" style="width:9em"></label> <button class="btn small">Save</button></form>` : '—'}</td></tr>`).join('')}</tbody></table>
  <details><summary>Add a share class</summary><form class="grid-form" data-form="cls">
    <label>Name<input name="name" required placeholder="Series A Preferred"></label>
    <label>Kind<select name="kind"><option value="preferred">Preferred</option><option value="common">Common</option></select></label>
    <label>Certificate prefix<input name="prefix" placeholder="PA"></label>
    <label>Authorized shares<input name="authorized" type="number" required></label>
    <label>Original issue price<input name="issuePrice" type="number" step="any" required></label><label>Par value per share<input name="par" type="number" step="any" min="0" value="0.00001"></label>
    <label>Liquidation preference (x)<input name="liqPref" type="number" step="0.1" value="1"></label>
    <label class="check"><input name="participating" type="checkbox"> Participating</label>
    <label>Participation cap (x, 0 = none)<input name="participationCap" type="number" step="0.1" value="0"></label>
    <label>Seniority (higher paid first)<input name="seniority" type="number" value="${data.classes.length}"></label>
    <label>Conversion ratio<input name="conversionRatio" type="number" step="any" value="1"></label>
    <label class="check"><input name="proRata" type="checkbox"> Pro-rata right in later rounds (preferred)</label>
    <label class="check"><input name="infoRights" type="checkbox"> Information rights (preferred)</label>
    <label>Major investor min. shares (0 = every holder)<input name="majorInvestorMin" type="number" min="0" value="0"></label>
    <button class="btn primary">Add class</button></form></details></section>
  <section class="card"><h2>Equity plans</h2><table><thead><tr><th>Plan</th><th class="r">Reserved</th><th class="r">Granted</th><th class="r">Returned</th><th class="r">Available</th></tr></thead><tbody>
  ${st.pools.map(p => `<tr><td>${esc(p.name)}</td><td class="r">${num(p.reservedTotal)}</td><td class="r">${num(p.granted)}</td><td class="r">${num(p.returned)}</td><td class="r">${num(p.available)}</td></tr>`).join('')}</tbody></table>
  ${protectiveNote(st, ['pool'])}<form class="grid-form" data-form="poolinc"><label>Plan<select name="poolId">${data.pools.map(p => `<option value="${p.id}">${esc(p.name)}</option>`).join('')}</select></label><label>Add shares to reserve<input name="shares" type="number" min="1" required></label><label>Board approval date<input name="date" type="date" value="${today()}"></label><button class="btn">Increase reserve</button></form></section>
  <section class="card"><h2>Data</h2><div class="row"><button class="btn" data-act="export">Export all data (JSON)</button><button class="btn" data-act="export-sensitive" title="The default export leaves the tax ID out">Export including tax ID</button><label class="btn">Import JSON<input type="file" accept="application/json" data-import hidden></label><button class="btn danger" data-act="reset">Delete company data</button></div></section>`;
}

// Questions an AI assistant connected to cap table records is commonly asked, and where the
// answer lives here. Status: 'yes' = built, 'partial' = built with a stated limit, 'no' = not built.
const CAPABILITIES = [
  ['Ownership and cap table by class', 'captable', 'yes', 'Fully diluted and outstanding, by holder and class, at any date.'],
  ['Voting power breakdown', 'voting', 'yes', 'Votes by holder and class, preferred as converted, non-voting classes excluded.'],
  ['SAFEs and convertible notes with terms', 'safes', 'yes', 'Cap, discount, interest, maturity, pro-rata right (sized in Model a round) and MFN clause.'],
  ['SAFE and note conversion at a financing', 'round', 'yes', 'Lower of cap price and discounted round price; note interest to the round date.'],
  ['Vesting schedule for a grant', 'grants', 'yes', 'Cliff, monthly tranches, vested and unvested, exercise windows.'],
  ['Fair market value records and expiry', 'compliance', 'yes', 'Values on record by type (independent appraisal, board determination, internal estimate), 12-month expiry and refresh after a priced round. Grants below the value in effect need a typed reason.'],
  ['Valuation workbench', 'valuation', 'yes', 'Draft common stock value estimates (OPM backsolve, PWERM, hybrid, marketability discounts), a printable draft report and an appraiser data package. Never a 409A valuation.'],
  ['Financing round history', 'rounds', 'yes', 'Each round with date, class, price, money raised and investors.'],
  ['Model a priced round, dilution and pool refresh', 'round', 'yes', 'Pre-money, raise, pool top-up before the round, SAFE conversion.'],
  ['Exit and liquidation waterfall', 'waterfall', 'yes', 'Preferences by seniority, participation and caps, conversion when it pays more; outstanding SAFEs and notes paid out or converted.'],
  ['Red flags and time-sensitive alerts', 'dashboard', 'yes', 'Overview: low option pool, stale records, MFN upgrades. Deadlines: expiring 409A, maturing notes, cliffs, exercise windows.'],
  ['Market benchmarks for SAFE terms', 'raise', 'partial', 'Compares your caps with market percentiles you enter; no built-in market data set.'],
  ['Compensation benchmarks by role', null, 'no', 'Needs a salary and equity data set this app does not have.'],
  ['Portfolio view across many companies', null, 'no', 'This app manages one company per account.'],
  ['Fund admin: NAV, IRR, capital calls, LP accounts', null, 'no', 'Investor-side fund accounting is outside this app.'],
];
function capabilitiesSection() {
  const L = { yes: 'Built', partial: 'Partly', no: 'Not built' };
  return `<section class="card"><h2>What an AI assistant can answer</h2>
  <p class="muted">Questions people commonly ask an AI assistant about their cap table, and where each answer lives in this app.</p>
  <div class="scroll"><table><thead><tr><th>Question it answers</th><th>Here</th><th>Notes</th></tr></thead><tbody>${CAPABILITIES.map(([q, link, s, note]) => `<tr><td>${q}</td><td><span class="tag ${s}">${L[s]}</span>${link ? ` <a href="#/${link}">Open</a>` : ''}</td><td class="muted">${note}</td></tr>`).join('')}</tbody></table></div>
  <p class="muted">${CAPABILITIES.filter(c => c[2] === 'yes').length} of ${CAPABILITIES.length} built in full.</p></section>`;
}
function votingView() {
  const st = deriveState(data, ui.asOf), v = votingPower(data, st);
  return `<div class="head"><h1>Voting power</h1>${asOfBar()}</div>
  <p class="muted">Each common share has one vote and preferred shares vote as if converted (shares × conversion ratio). Classes marked non-voting, unexercised options and SAFEs carry no votes. Mark a class non-voting on <a href="#/consents">Consents</a>.</p>
  <div class="kpis">${kpi('Total votes', num(v.total))}${kpi('Preferred share of the vote', pct(v.preferredPct))}${kpi('Holders needed for a majority', v.controlGroupSize || '—')}${kpi('Non-voting shares', num(v.nonVotingShares))}</div>
  <div class="grid2"><section class="card scroll"><h2>By holder</h2><table><thead><tr><th>Holder</th><th class="r">Votes</th><th class="r">Share</th></tr></thead><tbody>${v.rows.map(r => `<tr><td>${holderName(r.holderId)}</td><td class="r">${num(r.votes)}</td><td class="r">${pct(r.pct)}</td></tr>`).join('') || '<tr><td colspan="3" class="muted">Nobody holds voting shares yet.</td></tr>'}</tbody></table></section>
  <section class="card scroll"><h2>By class</h2><table><thead><tr><th>Class</th><th class="r">Votes</th><th class="r">Share</th></tr></thead><tbody>${v.byClass.map(r => `<tr><td>${clsName(r.classId)}</td><td class="r">${num(r.votes)}</td><td class="r">${pct(r.pct)}</td></tr>`).join('')}</tbody></table></section></div>`;
}
function how() {
  return `<div class="head"><h1>How it works</h1></div>${capabilitiesSection()}
  <section class="card prose">
  <h2>1. One ledger, everything derived</h2><p>Every action — issuing shares, granting options, exercising, transferring, terminating, recording a SAFE, growing the option plan — is saved as a dated entry in a ledger. The ownership table, certificates, vesting and every report are recalculated from that list. Picking an "as of" date replays the ledger up to that day, which is how historical ownership is shown.</p>
  <h2>2. Ownership table</h2><p><b>Outstanding</b> counts issued shares. <b>Fully diluted</b> adds every outstanding option and the unused part of the option plan. Each holder's percentage is their shares (plus options) divided by that total. SAFEs stay off the table until they convert.</p>
  <h2>3. Vesting</h2><p>A grant vests over a number of months with an optional cliff: nothing vests before the cliff, then the cliff's share vests at once, then a slice every period. On termination, the unvested part returns to the plan and the vested part stays exercisable. Exercising turns vested options into a new share certificate at the exercise price. Restricted stock (founder shares and RSAs) is issued up front and vests the same way; the company can buy back what has not vested when the holder leaves.</p>
  <p><b>Acceleration.</b> An award or a restricted stock certificate can vest early when the company is sold. <b>Single trigger</b> vests the chosen percent of what is still unvested on the date of the sale, if the holder is still there. <b>Double trigger</b> needs two things: a sale, and the holder being let go without cause or leaving for good reason within a window around it (by default 3 months before to 12 months after; a founder agreement may say, for example, one month before to twelve months after). The percent applies to what was unvested when they left, and whatever the percent leaves unvested stays unvested. Resigning, being dismissed for cause and any other reason never trigger it. If the holder leaves before any sale, the unvested options are held, and the company cannot repurchase unvested restricted shares, until the protection period before a sale has passed, in case a sale follows; if none does, they return to the plan or become repurchasable. Record a sale on Sale &amp; acceleration, record a departure with Terminate (awards) or Record departure (restricted shares), and a repurchase only takes what is still unvested after acceleration. Edit the terms of restricted shares with Vesting terms on the certificate; this adds a ledger entry and never rewrites the original. Acceleration is not carried by Open Cap Table (OCF) export or import.</p>
  <h2>4. Certificates</h2><p>Each issue gets a numbered certificate per class (CS-1, PS-1…). A transfer closes the old certificate and issues a new one to the buyer, plus a balance certificate if only part moved.</p>
  <h2>5. Priced round</h2><p>Pre-money is fully diluted: it includes the pool top-up and SAFE conversions. The price per share is pre-money ÷ pre-money shares; the investor gets investment ÷ price. The pool is topped up so the unused pool hits the target percentage after the round. Each SAFE converts at the lower of its cap price (cap ÷ company capitalisation before new money, which counts the SAFEs themselves but not this round's pool top-up, as in the YC post-money SAFE) and the round price less its discount. These depend on each other, so the app solves them together by repeating the calculation until it settles.</p>
  <h2>6. Exit payout</h2><p>Preferred classes are paid their preference (issue price × multiple) from the most senior down; equal seniority shares pro rata. What's left goes to common, options that are in the money (their exercise cash is added to the pot) and participating preferred (up to any cap). Non-participating preferred convert to common when that pays more; the app tries each class both ways until no class wants to switch. Outstanding SAFEs take the greater of their purchase amount (paid alongside the preferred) or their as-converted share at the cap; convertible notes are repaid principal plus interest before any stock, or convert if that pays more.</p>
  <h2>7. Share value estimate</h2><p>Runs the exit payout for several scenarios, discounts each result to today, weights them by probability and applies a marketability discount — a simplified probability-weighted method for setting exercise prices.</p>
  <h2>8. SAFEs and convertible notes</h2><p>Both sit in one list. A SAFE converts its amount; a note converts its principal plus simple interest up to the round date. Each converts at the lower of its cap price and the discounted round price. Notes past their maturity date are flagged.</p>
  <h2>9. Team equity</h2><p>For founders, employees, executives, officers and former employees: equity outstanding, vested and unvested, the final vesting date, what vests in the next 12 months, and vesting per calendar year. Shares held outright count as vested.</p>
  <h2>10. Issue equity in draft sets</h2><p>Issuances are prepared as a named set of rows (shares or options) that doesn't touch the ownership table. The set is checked as a batch against authorized shares and plan availability, with a preview of ownership before and after; once approved, it is issued to the ledger in one step.</p>
  <h2>11. Compliance &amp; tax</h2><p>409A values are recorded with dates; one is current for 12 months or until a priced round, and options granted below it are flagged. Stock-based compensation expense values each grant with Black-Scholes at grant and spreads it over the vesting period, reversing unvested expense on termination. The ISO $100K rule treats ISOs above $100,000 first exercisable per person per year as non-qualified. Form 3921 rows list each ISO exercise. The QSBS estimate applies the holding-period tiers to shares bought from the company.</p>
  <h2>12. Stakeholder records</h2><p>The stakeholder list can be searched, sorted, filtered and changed in bulk (relationship, cost center, invited). Access shows whether a person could get a holder login: they need an email and something to hold. A review queue flags likely duplicates (same employee ID, same email, or the same name ignoring case and punctuation) and records missing what tax forms need; merging moves every ledger entry and draft row to the kept record. A record that appears in the ledger can't be deleted, only merged.</p>
  <h2>13. Documents and templates</h2><p>Certificates, grant notices, board consents for draft sets, SAFE summaries, Form 3921 statements, a certificate of incumbency and annual meeting minutes are generated from the ledger each time they're opened. Agreement templates (confidentiality, advisor, IP assignment, contractor, founder stock purchase, warrant, promissory note, general board consent) take a stakeholder and a few terms and are saved under Documents so they can be edited and reopened. For restricted shares, Prepare 83(b) on Manage equity &gt; 83(b) elections fills the election in from the ledger, ready to check, sign and mail.</p>
  <h2>14. Deadlines and limits</h2><p>Due dates come from the records: Delaware's March 1 report, Form D 15 days after each first sale, Form 3921 by January 31, 409A renewals, note maturities, cliffs, 90-day exercise windows after termination and option expiry, plus your own reminders. Rule 701 compares the last 12 months of grants (at exercise price) with the larger of $1M or 15% of assets, or 15% of outstanding common. Delaware franchise tax is estimated both ways (authorized shares and assumed par value) and the lower is shown.</p>
  <h2>15. Accounts</h2><p>Sign-in uses email and password; passwords are stored as salted PBKDF2 hashes, five wrong attempts lock the account for a minute, and each account has its own company data. With two-step sign-in turned on (Security page), a second screen asks for the 6-digit code from an authenticator app; you can trust a device for 30 days or use a one-time backup code instead. If you asked for a page before signing in, you land on it afterwards. Data stays in this browser; a hosted version would move the ledger and accounts to a server.</p>
  </section>`;
}

function holderOptions() { return '<option value="">Choose…</option>' + data.stakeholders.map(s => `<option value="${s.id}">${esc(s.name)}</option>`).join(''); }

// ---------------- Events ----------------
// Report builder: [data-bld] controls change the working definition, then the page redraws.
const BLD_CLICK = new Set(['col-up', 'col-down', 'f-add', 'f-del', 'csv']);
app.addEventListener('click', (ev) => {
  const el = ev.target.closest('[data-bld]'); if (!el || !bld || !BLD_CLICK.has(el.dataset.bld)) return;
  ev.preventDefault();
  const k = el.dataset.bld;
  if (k === 'csv') { const r = runCustom(data, bld); download((bld.name || 'report') + '.csv', toCSV(r.columns, r.rows), 'text/csv'); return; }
  bld = applyChange(bld, k, k === 'f-del' ? { i: +el.dataset.i } : { key: el.dataset.key }); render();
});
app.addEventListener('change', (ev) => {
  const el = ev.target.closest('[data-bld]'); if (!el || !bld || BLD_CLICK.has(el.dataset.bld)) return;
  const k = el.dataset.bld;
  bld = applyChange(bld, k, k === 'col' ? { key: el.dataset.key, checked: el.checked } : { value: el.value, i: +el.dataset.i }); render();
});
app.addEventListener('submit', (ev) => {
  const f = ev.target.closest('[data-form="bld-save"]'); if (!f || !bld) return;
  ev.preventDefault(); ev.stopImmediatePropagation();
  const name = (new FormData(f).get('name') || '').toString().trim() || 'Custom report';
  bld = saveDef(data, bld, name); bldFor = bld.id; save(); go('reports?tab=custom');
});
app.addEventListener('click', (ev) => {
  const b = ev.target.closest('[data-portal-act]'); if (!b) return;
  ev.preventDefault();
  handlePortalAction(data, b, { asOf: ui.asOf, loaded: portalLoaded, current: () => data }).then(r => {
    if (r?.message) { if (location.hash.startsWith('#/documents')) toast(r.message); else ui.portalMsg = r.message; } if (r?.changed) save(); if (r?.documents) uploads.key = null;
    if (r?.reload) return reloadPortal(); render();
  }).catch(e => { ui.portalMsg = e.message; render(); });
});
app.addEventListener('submit', (ev) => {
  const f = ev.target.closest('[data-portal-form="token"]'); if (!f) return;
  ev.preventDefault(); ev.stopImmediatePropagation();
  handleTokenForm(f); reloadPortal();
});
app.addEventListener('submit', (ev) => {
  const f = ev.target.closest('[data-portal-form="guest"]'); if (!f) return;
  ev.preventDefault(); ev.stopImmediatePropagation();
  handleGuestForm(f).then(r => { ui.portalMsg = r.message; if (r.reload) return reloadPortal(); render(); });
});
installDealRooms(app);
let signPoll = 0;
function pollSignatures() { // browser-only mode; server mode has the live loop in signsync.js
  if (serverMode() || document.visibilityState !== 'visible') return;
  if (!data?.signatures?.some(x => !['completed', 'declined', 'voided'].includes(x.status))) return;
  refreshSignatures(data).then(r => { if (r.updated.length) { save(); render(); } }).catch(() => {});
}
if (!signPoll) signPoll = setInterval(pollSignatures, 60000);
app.addEventListener('click', async (ev) => {
  const b = ev.target.closest('[data-act]'); if (!b) return;
  const act = b.dataset.act;
  if (act.startsWith('pkg-') && await handlePackagesAct(act, b, pkgCtx())) return;
  if (act.startsWith('val-') && await handleValuationAct(act, b, valCtx())) return;
  if (act === 'signout') { stopSync(); Promise.resolve(signOut()).finally(() => { resetAccountUi(); resetDealRooms(); portalLoaded = null; data = null; go('login'); render(); }); }
  else if (act === 'menu') { const side = document.getElementById('side'); const open = side?.classList.toggle('open'); app.querySelector('.menu')?.setAttribute('aria-expanded', String(!!open)); if (open) side.querySelector('a.on, a')?.focus(); }
  else if (act === 'dash-custom') { const hidden = new Set(data.dashboard?.hidden || []); openDrawer({ title: 'Customize the overview', root: app, sticky: true, html: `<p class="muted">Choose what the overview shows. Changes apply straight away and are saved with the company.</p><div class="stack">${DASH_WIDGETS.map(([k, l]) => `<label class="check"><input type="checkbox" data-dashw="${k}" ${hidden.has(k) ? '' : 'checked'}> ${l}</label>`).join('')}</div>` }); }
  else if (act === 'sample') { data = sampleCompany(); save(); go('dashboard'); render(); }
  else if (act === 'csv') downloadCSV();
  else if (act === 'undo') await undoLast(corrections);
  else if (act === 'cancelcert') { if (await sure('Cancel this certificate?')) { addTx({ type: 'cancel_cert', date: today(), certId: b.dataset.id }); render(); } }
  else if (act === 'transfer') transferDialog(b.dataset.id);
  else if (act.startsWith('sec-')) secAction(act.slice(4), b.dataset.id);
  else if (act === 'vt-del') { data.vestingTemplates = vestingTemplates(data).filter(t => t.id !== b.dataset.id); save(); render(); }
  else if (act === 'applyround') applyRound();
  else if (act === 'export') download('company.json', JSON.stringify(exportableData(data), null, 2), 'application/json');
  else if (act === 'export-sensitive') { if (await sure('This file will include the company tax ID (EIN). Keep it somewhere private. Continue?')) download('company-with-tax-id.json', JSON.stringify(exportableData(data, { includeSensitive: true }), null, 2), 'application/json'); }
  else if (act === 'reset') { if (await sure(serverMode() ? 'Clear all data in this company? (Earlier versions stay available on the Companies page.)' : 'Delete all company data for this account?')) { try { await clearData(user.email); } catch (e) { alert(e.message); } render(); } }
  else if (act === 'expand') { const id = b.dataset.id; ui.expanded.has(id) ? ui.expanded.delete(id) : ui.expanded.add(id); render(); }
  else if (act === 'expandall') {
    const ids = [...app.querySelectorAll('[data-act="expand"]')].map(x => x.dataset.id);
    const allOpen = ids.every(id => ui.expanded.has(id));
    ids.forEach(id => allOpen ? ui.expanded.delete(id) : ui.expanded.add(id)); render();
  }
  else if (act === 'sm-del') { ui.safeModel.safes.splice(+b.dataset.i, 1); render(); }
  else if (act === 'sm-tab') { ev.preventDefault(); ui.safeModel.tab = b.dataset.tab; render(); }
  else if (act === 'sm-custom') { ev.preventDefault(); ui.safeModel.custom = true; render(); app.querySelector('[name="investment"]')?.focus(); }
  else if (act === 'codesdone') { setup.codes = null; setup.secret = null; render(); }
  else if (act === '2fa-off') {
    if (serverMode()) { const pw = await promptDialog('Turn off two-step sign-in?', { text: 'Signing in will ask for your password only.', label: 'Your password', type: 'password', autocomplete: 'current-password', required: true, requiredMessage: 'Enter your password.', confirmLabel: 'Turn off', danger: true }); if (pw) disableTwoStep(user.email, pw).then(render).catch(e => alert(e.message)); }
    else if (await sure('Turn off two-step sign-in?')) { disableTwoStep(user.email); render(); }
  }
  else if (act === 'forgetdevice') { forgetDevice(user.email); render(); }
  else if (act === 'board-del') { if (await sure('Remove this seat?')) { data.board.seats = data.board.seats.filter(s => s.id !== b.dataset.id); save(); render(); } }
  else if (act === 'board-sync') { consentSetup('board').participants = [...new Set((data.board?.seats || []).map(s => s.directorId).filter(Boolean))]; save(); render(); }
  else if (act === 'info-unsend') { if (data.company.infoSent) { delete data.company.infoSent[b.dataset.id]; save(); render(); } }
  else if (act === 'fmv-del') { if (await sure('Remove this 409A value?')) { data.fmvs = (data.fmvs || []).filter(f => f.id !== b.dataset.id); save(); render(); } }
  else if (act.startsWith('dr-')) {
    const s = drafts().find(x => x.id === b.dataset.id); if (!s) return;
    const touch = () => { s.updated = new Date().toISOString(); save(); render(); };
    if (act === 'dr-delrow' && s.status === 'draft') { s.rows.splice(+b.dataset.i, 1); touch(); }
    else if (act === 'dr-approve' && s.status === 'draft' && !checkDraftSet(data, s).length) { s.status = 'approved'; touch(); }
    else if (act === 'dr-reopen' && s.status === 'approved') { s.status = 'draft'; touch(); }
    else if (act === 'dr-delete' && s.status === 'draft' && await sure('Delete this draft set?')) { data.drafts = drafts().filter(x => x !== s); save(); go('issue'); }
  }
  else if (act === 'sh-csv') downloadRows(...STAKEHOLDER_CSV());
  else if (act === 'ledger-csv') downloadRows(...LEDGER_CSV());
  else if (act === 'f3921-csv') downloadRows(`form3921-${comp.year}.csv`, ['Employee', 'Employee address', 'Grant', 'Grant date', 'Exercise date', 'Exercise price', 'FMV on exercise', 'Shares'], form3921(data, comp.year).map(r => { const h = data.stakeholders.find(s => s.id === r.holderId); return [h?.name, h?.address, r.grantLabel, r.grantDate, r.exerciseDate, r.exercisePrice, r.fmvOnExercise ?? '', r.shares]; }));
  else if (act === 'sh-merge') mergeInto(b.dataset.keep, b.dataset.drop);
  else if (act === 'sh-invite') { const s = data.stakeholders.find(x => x.id === b.dataset.id); if (s) { s.invitedOn = today(); save(); render(); } }
  else if (act === 'sh-del') { if (!stakeholderRefs(data, b.dataset.id) && await sure('Delete this stakeholder?')) { data.stakeholders = data.stakeholders.filter(s => s.id !== b.dataset.id); save(); go('stakeholders'); } }
  else if (act === 'doc') openDoc(b.dataset.kind, b.dataset.id);
  else if (act === 'doc-del') { if (await sure('Delete this document?')) { data.documents = (data.documents || []).filter(d => d.id !== b.dataset.id); save(); render(); } }
  else if (act === 'task-done') { const t = (data.tasks || []).find(x => x.id === b.dataset.id); if (t) { t.done = !t.done; save(); render(); } }
  else if (act === 'fill-doc') openFillFromDocument({ ai: user && data ? docCtx().ai : null, companyState: data?.company?.state || '' }, b.closest('form'), b.dataset.kind === 'agent' ? 'agent' : 'company');
  else if (act === 'copy-val') { navigator.clipboard?.writeText(b.dataset.v); toast('Copied to the clipboard.'); }
  else if (act === 'mfn-apply') {
    const u = mfnUpgrades(data, deriveState(data, ui.asOf)).find(x => x.safeId === b.dataset.id); if (!u) return;
    if (!await sure(`Amend ${u.label} to the terms of ${u.fromLabel}?`)) return;
    addTx({ type: 'safe_amend', date: ui.asOf, safeId: u.safeId, cap: u.offer.cap, discount: u.offer.discount, fromSafeId: u.fromSafeId, note: 'MFN election' }); render();
  }
  else if (act === 'sign-send') {
    const k = b.dataset.kind, doc = b.dataset.doc, id = b.dataset.id; let html, title, parties;
    if (serverMode() && !currentCompany()) return toast('Open a company before sending a document for signature.', 'error');
    if (!storeCanWrite()) return toast('You have view-only access to this company.', 'error');
    if (k === 'packet') { const p = (data.packets || []).find(x => x.id === id); if (!p) return; html = packetDoc(p, doc); title = `${(PACKET_DOCS.find(x => x[0] === doc) || [, doc])[1]} · ${data.stakeholders.find(x => x.id === p.holderId)?.name || ''}`; }
    else if (k === 'safe') { const s = deriveState(data, '9999-12-31').safes.find(x => x.id === id); if (!s) return; html = convertibleDoc(data, s); title = s.label + ' terms'; parties = { investor: s.holderId }; }
    else if (k === 'consent') { const c = (data.consents || []).find(x => x.id === id); if (!c) return; html = writtenConsentDoc(data, c, consentTally(data, deriveState(data, today()), c), hid => data.stakeholders.find(x => x.id === hid)?.name || 'Unknown'); title = c.title; }
    else { const d = (data.documents || []).find(x => x.id === id); const t = d && TEMPLATES.find(x => x.id === d.templateId); if (!t) return; html = renderTemplate(data, t, d.values); title = d.title; parties = { party: d.values?.party }; }
    b.disabled = true; b.textContent = 'Sending…';
    sendForSignature(data, { kind: k, docId: doc, recordId: id, html, title, parties, delivery: b.dataset.delivery || 'email' })
      .then((r) => { applySignuDoc(data, r.envelope); /* a live update may have re-read data while sending */ save(); render(); toast(`Sent "${title}" for signature.`); if (serverMode()) requestRefresh(); })
      .catch(e => { ui.esignMsg = 'Not sent: ' + e.message; render(); toast('Not sent: ' + e.message, 'error'); });
  }
  else if (act === 'pkt-doc' || act === 'esign-copy' || act === 'pkt-step' || act === 'pkt-sendall' || act === 'pkt-void') {
    const p = (data.packets || []).find(x => x.id === b.dataset.id); if (!p) return;
    if (act === 'pkt-doc') { showHtml(packetDoc(p, b.dataset.doc), b.dataset.doc); return; }
    if (act === 'esign-copy') { navigator.clipboard?.writeText(JSON.stringify(envelopeRequest(data, p, b.dataset.doc, { send: !!data.esign?.send }), null, 2)); b.textContent = 'Copied'; toast('Request copied to the clipboard.'); return; }
    p.docs = p.docs || {};
    if (act === 'pkt-void') { if (!await sure('Void this packet? The documents stay for the record but cannot be signed or issued.')) return; p.voided = today(); }
    else if (act === 'pkt-sendall') { for (const [k, , sig] of PACKET_DOCS) if (sig && (p.docs[k]?.status || 'prepared') === 'prepared') p.docs[k] = { status: 'sent', sentOn: today() }; }
    else { const k = b.dataset.doc, cur = p.docs[k] || { status: 'prepared' }; p.docs[k] = cur.status === 'prepared' ? { status: 'sent', sentOn: today() } : { ...cur, status: 'signed', signedOn: today() }; }
    save(); render();
  }
  else if (act === 'fr-next' ||act === 'fr-withdraw' || act === 'fr-del' || act === 'fr-print') {
    const offers = data.fundraise?.offers || [], o = offers.find(x => x.id === b.dataset.id); if (!o) return;
    if (act === 'fr-print') { const row = fundraiseSummary(data).rows.find(x => x.id === o.id); showHtml(offerTermsDoc(row)); return; }
    if (act === 'fr-del') { data.fundraise.offers = offers.filter(x => x.id !== o.id); save(); render(); return; }
    if (act === 'fr-withdraw') { if (!await sure('Withdraw this SAFE offer?')) return; o.status = 'withdrawn'; o.withdrawnOn = today(); save(); render(); return; }
    const next = OFFER_NEXT[o.status]?.[0]; if (!next) return;
    if (next === 'funded') {
      const row = fundraiseSummary(data).rows.find(x => x.id === o.id);
      const n = data.ledger.filter(t => t.type === 'safe' && t.kind !== 'note').length + 1;
      const txId = uid('tx');
      data.ledger.push({ id: txId, recorded: new Date().toISOString(), by: user.email, type: 'safe', kind: 'safe', date: today(), holderId: o.holderId, amount: +o.amount, cap: row.cap || 0, discount: row.discount || 0, rate: 0, maturity: '', label: 'SAFE-' + n });
      o.txId = txId;
    }
    o.status = next; o[next + 'On'] = today(); save(); render();
  }
  else if (act === 'filing-del') { data.company.filings = (data.company.filings || []).filter(x => x.id !== b.dataset.id); save(); render(); }
  else if (act === 'task-del') { data.tasks = (data.tasks || []).filter(x => x.id !== b.dataset.id); save(); render(); }
  else if (act === 'delview') { data.savedViews = (data.savedViews || []).filter(v => v.id !== b.dataset.id); save(); render(); }
  else if (act === 'setup-discard') { setupUi.parsed = null; render(); }
  else if (act === 'setup-apply') {
    const p = setupUi.parsed; if (!p) return;
    if (p.name) data.company.name = p.name;
    if (p.state) { data.company.state = p.state; data.company.country = data.company.country || 'United States'; }
    if (p.totalAuthorized) data.company.charterAuthorized = p.totalAuthorized;
    for (const k of p.classes) {
      const hit = data.classes.find(x => x.name.toLowerCase() === k.name.toLowerCase() || (k.name.toLowerCase() === 'common' && x.kind === 'common' && data.classes.filter(y => y.kind === 'common').length === 1));
      if (hit) { hit.authorized = k.authorized; if (k.par != null) hit.par = k.par; }
      else data.classes.push({ id: uid('cls'), name: k.name, kind: k.kind, authorized: k.authorized, par: k.par ?? undefined, issuePrice: k.kind === 'common' ? 0.0001 : 1, liqPref: k.kind === 'preferred' ? 1 : 0, participating: false, participationCap: 0, seniority: k.kind === 'preferred' ? data.classes.length : 0, conversionRatio: 1 });
    }
    setupUi.parsed = null; save(); render();
  }
  else if (act === 'setup-delsig') { data.company.signatories.splice(+b.dataset.i, 1); save(); render(); }
  else if (act === 'setup-finish') { if (setupProgress(data).ready) { data.setupDone = today(); save(); go('dashboard'); } }
  else if (act === 'journey-svg') { const svg = app.querySelector('svg.journey'); if (svg) download('journey.svg', svg.outerHTML.replace(/var\((--[\w-]+)\)/g, (m, v) => CHART_PRINT[v] || '#000000'), 'image/svg+xml'); }
  else if (act === 'rounds-csv') downloadRows('funding-rounds.csv', ['Round', 'Type', 'Date', 'Price per share', 'Cash raised', 'Post-money', 'Fully diluted after'], fundingRounds(data).map(r => [r.name, ROUND_KIND[r.kind], r.date, r.price, r.cash, r.post, r.fd]));
  else if (act === 'upd-open') { const u = (data.updates || []).find(x => x.id === b.dataset.id); if (u) showHtml(investorUpdateDoc(data, u, u.metrics ? updateMetrics() : []), u.subject); }
  else if (act === 'upd-mail') {
    const u = (data.updates || []).find(x => x.id === b.dataset.id); if (!u) return;
    const to = u.recipients.map(id => data.stakeholders.find(s => s.id === id)?.email).filter(Boolean);
    const body = [u.metrics ? updateMetrics().map(([k, v]) => `${k}: ${v}`).join('\n') : '', u.highlights && 'Highlights\n' + u.highlights, u.lowlights && 'Challenges\n' + u.lowlights, u.asks && 'How you can help\n' + u.asks].filter(Boolean).join('\n\n');
    location.href = `mailto:?bcc=${encodeURIComponent(to.join(','))}&subject=${encodeURIComponent(u.subject)}&body=${encodeURIComponent(body)}`;
    u.sentOn = today(); save();
  }
  else if (act === 'upd-del') { if (await sure('Delete this update?')) { data.updates = (data.updates || []).filter(x => x.id !== b.dataset.id); save(); render(); } }
  else if (act.startsWith('cs-')) {
    const c = (data.consents || []).find(x => x.id === b.dataset.id);
    if (act === 'cs-tpldel') { const s = consentSetup(b.dataset.body); s.templates = s.templates.filter(t => t.id !== b.dataset.id); save(); render(); }
    else if (!c) return;
    else if (act === 'cs-circ') { c.circulated = today(); save(); render(); }
    else if (act === 'cs-withdraw') { if (await sure('Withdraw this consent? Responses are kept on record.')) { c.withdrawn = today(); save(); render(); } }
    else if (act === 'cs-del') { if (await sure('Delete this consent?')) { data.consents = data.consents.filter(x => x !== c); save(); go('consents' + (c.body === 'board' ? '' : '?body=shareholder')); } }
    else if (act === 'cs-print') showHtml(writtenConsentDoc(data, c, consentTally(data, deriveState(data, today()), c), id => data.stakeholders.find(s => s.id === id)?.name || 'Unknown'), c.title);
  }
  else if (act === 'cls-vote') { const k = data.classes.find(x => x.id === b.dataset.id); if (k) { k.voting = k.voting === false ? undefined : false; save(); render(); } }
  else if (act === 'scn-del') { if (await sure('Delete this scenario?')) { data.scenarios = (data.scenarios || []).filter(x => x.id !== b.dataset.id); save(); render(); } }
  else if (act === 'rp-gen') generateReport(b.dataset.id, b.dataset.custom);
  else if (act === 'rp-print') printReport(b.dataset.id);
  else if (act === 'sale-clear') { salePrev.terminations = []; render(); }
  else if (act === 'ocf-export') downloadOCF(data, { asOf: ui.asOf });
  else if (act === 'ocf-import') startOcfImport();
  else if (act === 'bld-csv-saved') { const c = (data.customReports || []).find(x => x.id === b.dataset.id); if (c) { const r = runCustom(data, c); download((c.name || 'report') + '.csv', toCSV(r.columns, r.rows), 'text/csv'); } }
  else if (act === 'rp-del') { data.customReports = (data.customReports || []).filter(x => x.id !== b.dataset.id); save(); render(); }
  else if (act === 'slip-open') openSlips([b.dataset.id]);
  else if (act === 'slip-all') { const st = deriveState(data, ui.asOf); openSlips(slipPeople(st).filter(s => TEAM_RELATIONSHIPS.includes((s.relationship || '').toLowerCase())).map(s => s.id)); }
});
app.addEventListener('change', (ev) => {
  if (ev.target.matches('[data-pkgsel]') || ev.target.closest('form[data-form="pkg-filter"]') || ev.target.matches('form[data-form="pkg"] [name="includeEin"]')) { const pc = onPackagesChange(pkgCtx(), ev.target); if (pc === 'render') keepFocus(render); return; }
  if (ev.target.matches('[data-ocr-file]')) { const f = ev.target.files[0]; ev.target.value = ''; if (f) startDocImport(f, 'charter'); return; }
  if (ev.target.matches('[data-asof]')) { ui.asOf = ev.target.value || today(); keepFocus(render); }
  if (ev.target.matches('[data-dissolve]')) { const dz = data.company.dissolution || (data.company.dissolution = {}); if (ev.target.checked) dz[ev.target.dataset.dissolve] = today(); else delete dz[ev.target.dataset.dissolve]; save(); render(); }
  if (ev.target.matches('[data-sm-holder]')) { ui.safeModel.holderId = ev.target.value; render(); }
  if (ev.target.matches('[data-sm-existing]')) { ui.safeModel.terms.includeSafes = ev.target.checked; render(); }
  if (ev.target.closest('form')?.dataset.form === 'sm-terms') { const d = Object.fromEntries(new FormData(ev.target.closest('form'))); Object.assign(ui.safeModel.terms, { investment: +d.investment, preMoney: +d.preMoney, targetPoolPct: +d.targetPoolPct }); ui.safeModel.custom = true; keepFocus(render); }
  if (ev.target.closest('form')?.dataset.form === 'comp-input') {
    const t = ev.target;
    if (t.name === 'cCorp') comp.cCorp = t.checked; else if (t.name in comp) comp[t.name] = +t.value;
    keepFocus(render);
  }
  if (ev.target.matches('[data-vt-pick]')) {
    const t = vestingTemplates(data).find(x => x.id === ev.target.value); const f = ev.target.closest('form');
    if (t) { const a = applyVestingTemplate(t); f.querySelector('[name="months"]').value = a.months; f.querySelector('[name="cliffMonths"]').value = a.cliffMonths; f.querySelector('[name="every"]').value = a.every; f.querySelector('[name="acceleration"]').value = a.acceleration; }
  }
  if (ev.target.matches('[data-seccol]')) {
    data.securityColumns = [...app.querySelectorAll('[data-seccol]')].filter(x => x.checked).map(x => x.dataset.seccol);
    if (!data.securityColumns.length) data.securityColumns = [...DEFAULT_SEC_COLUMNS];
    save(); render(); app.querySelector('details.pop')?.setAttribute('open', '');
  }
  if (ev.target.matches('[data-capcol]')) {
    const chosen = [...app.querySelectorAll('[data-capcol]')].filter(x => x.checked).map(x => x.dataset.capcol);
    location.hash = withQuery(route()[0], { cols: (chosen.length ? chosen : DEFAULT_CAP_COLS).join(',') });
  }
  if (ev.target.matches('[data-cs-tpl]') && ev.target.value) {
    const t = consentSetup(ev.target.dataset.body).templates.find(x => x.id === ev.target.value); const f = ev.target.closest('form');
    if (t) { const ta = f.querySelector('[name="resolutions"]'); ta.value = (ta.value.trim() ? ta.value.trim() + '\n\n' : '') + t.text; const ti = f.querySelector('[name="title"]'); if (!ti.value) ti.value = t.title; }
    ev.target.value = '';
  }
  if (ev.target.matches('[data-cs-set]') && ev.target.value) {
    const s = drafts().find(x => x.id === ev.target.value); const f = ev.target.closest('form');
    if (s) {
      const total = s.rows.reduce((a, r) => a + r.shares, 0);
      const lines = s.rows.map(r => `${data.stakeholders.find(h => h.id === r.holderId)?.name || 'Unknown'}: ${num(r.shares)} ${s.kind === 'options' ? `${r.optionType || ''} options at ${price(r.strike)} per share` : `shares at ${price(r.price)} per share`}`).join('; ');
      const ta = f.querySelector('[name="resolutions"]');
      ta.value = (ta.value.trim() ? ta.value.trim() + '\n\n' : '') + `the ${s.kind === 'options' ? 'grant of stock options' : 'issuance of shares'} described in "${s.name}" (${s.rows.length} recipient${s.rows.length === 1 ? '' : 's'}, ${num(total)} shares in total) is approved: ${lines}.`;
      const ti = f.querySelector('[name="title"]'); if (!ti.value) ti.value = s.name;
    }
    ev.target.value = '';
  }
  if (ev.target.closest('form')?.dataset.form === 'scn-edit') {
    const f = ev.target.closest('form'); const s = (data.scenarios || []).find(x => x.id === f.dataset.id);
    if (s) { const d = Object.fromEntries(new FormData(f)); Object.assign(s, scenarioFields(s.type, d, f)); save(); keepFocus(render); }
  }
  if (ev.target.matches('[data-rpcol]')) { const o = reportOpts(ev.target.dataset.id); o.columns = [...app.querySelectorAll('[data-rpcol]')].filter(x => x.checked).map(x => x.dataset.rpcol); render(); app.querySelector('details.pop')?.setAttribute('open', ''); }
  if (ev.target.closest('form')?.dataset.form === 'rp-opts') { const f = ev.target.closest('form'); const d = Object.fromEntries(new FormData(f)); Object.assign(reportOpts(f.dataset.id), { asOf: d.asOf || today(), from: d.from || '', to: d.to || '', months: +d.months || 12 }); keepFocus(render); }
  if (ev.target.matches('[data-slip-holder]')) location.hash = withQuery('slips', { holder: ev.target.value });
  if (ev.target.closest('form')?.dataset.form === 'slip-exits') { const d = new FormData(ev.target.closest('form')); slipUi.exits = slipUi.exits.map((v, i) => Math.max(0, +d.get('e' + i) || 0)); keepFocus(render); }
  if (ev.target.matches('[data-dashw]')) {
    const hidden = new Set(data.dashboard?.hidden || []); ev.target.checked ? hidden.delete(ev.target.dataset.dashw) : hidden.add(ev.target.dataset.dashw);
    data.dashboard = { ...(data.dashboard || {}), hidden: [...hidden] }; save(); render();
  }
  if (ev.target.closest('form')?.dataset.form === 'raise-in') { const d = Object.fromEntries(new FormData(ev.target.closest('form'))); Object.assign(raiseUi, { raise: +d.raise || 0, preMoney: +d.preMoney || 0, poolTopUpPct: +d.poolTopUpPct || 0, dilutionPct: d.dilutionPct }); keepFocus(render); }
  if (ev.target.matches('[data-savedview]') && ev.target.value) { const v = (data.savedViews || []).find(x => x.id === ev.target.value); if (v) location.hash = '#/' + v.page + (v.query ? '?' + v.query : ''); }
  if (ev.target.matches('[data-selectall]')) { ev.target.closest('form').querySelectorAll('input[name="ids"]').forEach(x => { x.checked = ev.target.checked; }); }
  if (ev.target.matches('[data-relfilter]')) { location.hash = withQuery(route()[0], { relationship: ev.target.value, page: 1 }); }
  if (ev.target.matches('[data-pagesize]')) { location.hash = withQuery(route()[0], { page_size: ev.target.value, page: 1 }); }
  if (ev.target.matches('[data-import]')) {
    const file = ev.target.files[0]; if (!file) return;
    file.text().then(t => importCompanyFile(JSON.parse(t), {
      data: () => data,
      replace: (d) => { data = d; save(); render(); },
      reopen: () => { go('dashboard'); render(); },
    })).catch(e => alert(e.message));
  }
  const f = ev.target.closest('form');
  if (f?.dataset.form === 'roundinput') { const d = new FormData(f); Object.assign(ui.roundForm, Object.fromEntries(d)); ui.roundForm.includeSafes = d.has('includeSafes'); ui.roundForm.proRataTake = d.has('proRataTake'); keepFocus(render); }
  if (f?.dataset.form === 'exitinput') { ui.exit = +ev.target.value; keepFocus(render); }
  if (f?.dataset.form === 'val-inputs') { valuationFormChange(valCtx(), f); keepFocus(render); }
});
app.addEventListener('input', (ev) => {
  if (ev.target.name === 'exitRange') { ui.exit = +ev.target.value; keepFocus(render); }
});
function keepFocus(fn) {
  const a = document.activeElement; const name = a?.name; const isRange = a?.type === 'range';
  fn();
  if (name) { const el = app.querySelector(`[name="${name}"]`); if (el) { el.focus(); if (!isRange && el.setSelectionRange && el.type === 'text') el.setSelectionRange(el.value.length, el.value.length); } }
}

// What the confirmation toast says after a form is saved; anything not listed says "Saved."
const SAVED = { issue: 'Shares issued.', grant: 'Award granted.', transfer: 'Transfer recorded.', exercise: 'Exercise recorded.', settle: 'Units settled.', forfeit: 'Award given up.', repurchase: 'Repurchase recorded.', 'vest-amend': 'Vesting terms recorded.', 'cert-terminate': 'Departure recorded.', safe: 'Recorded.', stakeholder: 'Stakeholder added.', 'setup-holder': 'Shareholder added.', poolinc: 'Reserve increased.', coc: 'Sale recorded.', terminate: 'Termination recorded.', 'dr-row': 'Row added.', 'dr-issue': 'Issued to the ledger.', room: 'Data room created.', 'fr-offer': 'SAFE created.', 'task-add': 'Reminder added.', 'fmv-add': 'Value recorded.', saveview: 'View saved.' };
const QUIET_FORMS = new Set(['sm-add', 'setup-parse']);
app.addEventListener('submit', async (ev) => {
  const f = ev.target; const kind = f.dataset.form; if (!kind) return;
  ev.preventDefault();
  const d = Object.fromEntries(new FormData(f));
  const err = (m) => { const e = f.closest('.overlay')?.querySelector('[data-formerr]') || app.querySelector('#formerr'); if (e) { e.textContent = m; e.scrollIntoView({ block: 'nearest' }); } else alert(m); };
  if (kind === 'val-inputs') return; // the valuation inputs recalculate as they change
  if (handlePackagesForm(kind, d, f, pkgCtx(), err)) return;
  if (handleValuationForm(kind, d, f, valCtx(), err)) return;
  switch (kind) {
    case '2fa-on':
      enableTwoStep(user.email, setup.secret, d.code).then(codes => { setup.codes = codes; setup.err = ''; render(); }).catch(e => { setup.err = e.message; render(); });
      return;
    case 'sm-add': ui.safeModel.safes.push({ id: uid('hyp'), name: d.name, label: d.name, amount: +d.amount, cap: +d.cap || 0, discount: (+d.discount || 0) / 100 }); break;
    case 'sm-terms': return;
    case 'dec-filter': location.hash = withQuery('decisions', { source: d.source || '', action: d.action || '', from: d.from || '', to: d.to || '', search: (d.search || '').trim(), page: 1 }); return;
    case 'ctsearch': location.hash = withQuery(route()[0], { search: d.search.trim(), page: 1 }); return;
    case 'newco': data = emptyCompany(d.name.trim()); data.setupStarted = today(); save(); go('setup/company'); return;
    case 'setup-company': Object.assign(data.company, { name: d.name.trim(), country: d.country, state: d.state.trim(), incorporated: d.incorporated, currency: d.currency, entityType: d.entityType, ein: d.ein.trim(), address: d.address.trim() }); save(); go('setup/admin'); return;
    case 'setup-parse': setupUi.text = d.text; setupUi.parsed =parseCharter(d.text); if (!setupUi.parsed.name && !setupUi.parsed.classes.length) { setupUi.parsed = null; return alert('No company name or share classes were found in that text. Check that it is the certificate of incorporation.'); } break;
    case 'setup-admin': data.company.admin = { name: d.name.trim(), email: d.email.trim(), title: d.title.trim(), phone: d.phone.trim() }; save(); go('setup/signatories'); return;
    case 'setup-sig': (data.company.signatories || (data.company.signatories = [])).push({ name: d.name.trim(), title: d.title.trim(), email: (d.email || '').trim(), signs: [d.certs && 'certificates', d.grants && 'grants', d.consents && 'consents'].filter(Boolean) }); save(); break;
    case 'setup-classedit': { const k = data.classes.find(x => x.id === f.dataset.id); if (!k) return; const st = deriveState(data, '9999-12-31'); const iss = st.certs.filter(x => x.classId === k.id).reduce((a, x) => a + x.shares, 0); if (+d.authorized < iss) return alert(`${num(iss)} shares of ${k.name} are already issued.`); k.authorized = +d.authorized; k.par = d.par === '' ? undefined : +d.par; save(); break; }
    case 'setup-holder': {
      let id = d.holderId;
      if (!id) { if (!d.name.trim()) return err('Choose a stakeholder or type a name.'); const s = { id: uid('sh'), name: d.name.trim(), email: (d.email || '').trim(), type: d.type, relationship: d.relationship, title: '', employeeId: '', costCenter: '', address: '' }; data.stakeholders.push(s); id = s.id; }
      const k = data.classes.find(x => x.id === d.classId); const st = deriveState(data, '9999-12-31');
      const used = st.certs.filter(x => x.classId === k.id).reduce((a, x) => a + x.shares, 0) + st.pools.filter(p => p.classId === k.id).reduce((a, p) => a + p.reservedTotal, 0);
      if (used + +d.shares > k.authorized) return err(`Only ${num(k.authorized - used)} ${k.name} shares are left to issue. Raise the authorized count on the Share classes step if the certificate allows more.`);
      addTx({ type: 'issue', date: d.date, holderId: id, classId: k.id, shares: +d.shares, price: +d.price || 0, note: 'Recorded at setup' }); break;
    }
    case 'stakeholder': data.stakeholders.push({ id: uid('sh'), ...shFields(d) }); save(); break;
    case 'sh-edit': { const s = data.stakeholders.find(x => x.id === f.dataset.id); if (!s) return; Object.assign(s, shFields(d)); save(); break; }
    case 'sh-mergeinto': if (!d.keepId) return; mergeInto(d.keepId, f.dataset.id); return;
    case 'sh-bulk': {
      const ids = new FormData(f).getAll('ids'); if (!ids.length) return alert('Select at least one stakeholder.');
      const pick = data.stakeholders.filter(s => ids.includes(s.id)); const val = (d.value || '').trim();
      if (d.action === 'relationship') { if (!RELATIONSHIPS.includes(val)) return alert('Choose one of: ' + RELATIONSHIPS.join(', ')); pick.forEach(s => { s.relationship = val; }); }
      else if (d.action === 'costCenter') pick.forEach(s => { s.costCenter = val; });
      else if (d.action === 'invite') { const st = deriveState(data, ui.asOf); const ok = pick.filter(s => ['ready', 'invited'].includes(accessStatus(data, st, s).code)); ok.forEach(s => { s.invitedOn = today(); }); if (ok.length < pick.length) alert(`${pick.length - ok.length} skipped: they need an email and something to hold.`); }
      else if (d.action === 'delete') {
        const free = pick.filter(s => !stakeholderRefs(data, s.id));
        if (!free.length) return alert('None of the selected records can be deleted: they appear in the ledger or a draft. Merge them instead.');
        if (!await sure(`Delete ${free.length} stakeholder${free.length === 1 ? '' : 's'}?${free.length < pick.length ? ` ${pick.length - free.length} with history will be kept.` : ''}`)) return;
        data.stakeholders = data.stakeholders.filter(s => !free.includes(s));
      }
      save(); break;
    }
    case 'doc-minutes': docState.minutesYear = +d.year; openDoc('minutes', d.year); return;
    case 'tpl': {
      const t = TEMPLATES.find(x => x.id === f.dataset.id); if (!t) return;
      const docs = data.documents || (data.documents = []);
      const partyName = data.stakeholders.find(s => s.id === d.party)?.name;
      let doc = docs.find(x => x.id === f.dataset.doc);
      if (doc) Object.assign(doc, { values: d, title: t.name + (partyName ? ' · ' + partyName : ''), updated: new Date().toISOString() });
      else { doc = { id: uid('doc'), templateId: t.id, title: t.name + (partyName ? ' · ' + partyName : ''), values: d, created: new Date().toISOString() }; docs.push(doc); }
      save(); showHtml(renderTemplate(data, t, d), doc.title); go(d.txId ? 'manage?tab=83b' : 'documents'); return;
    }
    case 'saveview': { const q = query(); q.set('cols', capCols().join(',')); (data.savedViews || (data.savedViews = [])).push({ id: uid('view'), page: route()[0], name: d.name.trim(), query: q.toString() }); save(); break; }
    case 'raise-in': return;
    case 'slip-exits': return;
    case 'rp-opts': return;
    case 'scn-edit': return;
    case 'scn-new': { const s = { id: uid('scn'), type: f.dataset.type, created: new Date().toISOString(), ...scenarioFields(f.dataset.type, d, f) }; (data.scenarios || (data.scenarios = [])).push(s); save(); go('scenario/' + s.id); return; }
    case 'scn-compare': { const ids = new FormData(f).getAll('ids'); location.hash = withQuery('scenarios', { compare: ids.join(',') }); return; }
    case 'rp-search': location.hash = withQuery('reports', { search: d.search.trim() }); return;
    case 'rp-save': { const o = reportOpts(f.dataset.id); const c = { id: uid('rep'), base: f.dataset.id, name: d.name.trim(), opts: { from: o.from, to: o.to, months: o.months, columns: [...o.columns] } }; (data.customReports || (data.customReports = [])).push(c); save(); go('reports?tab=custom'); return; }
    case 'cs-dirs': consentSetup('board').participants = new FormData(f).getAll('ids'); save(); break;
    case 'cs-tpladd': consentSetup(f.dataset.body).templates.push({ id: uid('ctpl'), title: d.title.trim(), text: d.text.trim() }); save(); break;
    case 'cs-new': {
      const body = f.dataset.body; const resolutions = d.resolutions.split(/\n\s*\n|\r?\n/).map(x => x.trim().replace(/^RESOLVED,\s*/i, '')).filter(Boolean);
      if (body === 'board' && !consentSetup('board').participants.length) return alert('Choose the directors under "Manage board consents" first.');
      const c = { id: uid('cons'), body, title: d.title.trim(), resolutions, threshold: d.threshold, participants: body === 'board' ? [...consentSetup('board').participants] : [], responses: {}, created: new Date().toISOString() };
      (data.consents || (data.consents = [])).push(c); save(); go('consent/' + c.id); return;
    }
    case 'cs-resp': {
      const c = (data.consents || []).find(x => x.id === f.dataset.id); if (!c || !c.circulated || c.withdrawn) return;
      const answer = ev.submitter?.value || '';
      if (answer) c.responses[f.dataset.holder] = { answer, date: d.date || today() }; else delete c.responses[f.dataset.holder];
      save(); break;
    }
    case 'bench': data.benchmarks = { source: d.source.trim(), p25: +d.p25 || 0, p50: +d.p50 || 0, p75: +d.p75 || 0 }; save(); break;
    case 'upd': {
      const rec = { subject: d.subject.trim(), date: d.date, highlights: d.highlights.trim(), lowlights: d.lowlights.trim(), asks: d.asks.trim(), metrics: 'metrics' in d, recipients: new FormData(f).getAll('recipients') };
      const list = data.updates || (data.updates = []); const u = list.find(x => x.id === f.dataset.id);
      if (u) Object.assign(u, rec); else list.push({ id: uid('upd'), created: new Date().toISOString(), ...rec });
      save(); go('updates'); return;
    }
    case 'pkt-new': {
      let id = d.holderId;
      if (!id) { if (!d.name.trim()) return alert('Choose a person or type a name.'); const sh = { id: uid('sh'), name: d.name.trim(), email: (d.email || '').trim(), type: 'individual', relationship: 'Founder', title: 'Co-founder', employeeId: '', costCenter: '', address: '' }; data.stakeholders.push(sh); id = sh.id; }
      const pkt = { id: uid('pkt'), type: 'hire_cofounder', holderId: id, shares: +d.shares, price: +d.price, months: +d.months || 0, cliff: +d.cliff || 0, ...packetFromForm(d), prior: (d.prior || 'None').trim(), date: d.date, created: new Date().toISOString(), docs: {} };
      (data.packets || (data.packets = [])).push(pkt); save(); go('cofounder/' + pkt.id); return;
    }
    case 'pkt-issue': {
      const p = (data.packets || []).find(x => x.id === f.dataset.id); if (!p || p.txId || packetStatus(p, today()).status !== 'ready') return;
      const txId = uid('tx');
      data.ledger.push({ id: txId, recorded: new Date().toISOString(), by: user.email, type: 'issue', date: p.date, holderId: p.holderId, classId: d.classId, shares: p.shares, price: p.price, note: 'Co-founder purchase', vesting: { months: p.months, cliff: p.cliff, accel: p.accel || 'none', ...(p.accel && p.accel !== 'none' ? { accelPct: p.accelPct ?? 100, ...(p.accel === 'double' ? { doubleTriggerWindowMonths: p.doubleTriggerWindowMonths ?? 12, preWindowMonths: p.preWindowMonths ?? 3 } : {}) } : {}), ...(p.accelIfNotAssumed ? { accelIfNotAssumed: true } : {}) } });
      p.txId = txId; save(); render(); return;
    }
    case 'esign-url': data.esign = { url: (d.url || '').trim(), send: d.send === '1' }; save(); render(); return;
    case 'esign-apply': {
      let payload; try { payload = JSON.parse(d.json); } catch { ui.esignMsg = 'That is not valid JSON.'; render(); return; }
      const applied = applySignuDoc(data, payload);
      ui.esignMsg = applied.length ? `Updated ${applied.map(a => `${a.doc} → ${a.status}`).join(', ')}.` : 'No envelope in that JSON belongs to a packet here (its metadata needs packetId and doc).';
      if (applied.length) save(); render(); return;
    }
    case 'pkt-83b':{ const p = (data.packets || []).find(x => x.id === f.dataset.id); if (!p) return; p.election83b = { mailedOn: d.mailedOn, tracking: (d.tracking || '').trim(), proofSaved: !!d.proofSaved }; save(); render(); return; }
    case 'fr-terms':data.fundraise = { ...(data.fundraise || {}), target: +d.target || 0, cap: +d.cap || 0, discount: (+d.discount || 0) / 100, closeBy: d.closeBy || '', offers: data.fundraise?.offers || [] }; save(); go('fundraise'); return;
    case 'fr-offer': {
      let id = d.holderId;
      if (!id) { if (!d.name.trim()) return alert('Choose an investor or type a name.'); const inv = { id: uid('sh'), name: d.name.trim(), type: 'entity', relationship: 'investor', email: '' }; data.stakeholders.push(inv); id = inv.id; }
      const fr = data.fundraise || (data.fundraise = { offers: [] }); (fr.offers || (fr.offers = [])).push({ id: uid('ofr'), holderId: id, amount: +d.amount, cap: d.cap === '' ? '' : +d.cap, discount: d.discount === '' ? '' : +d.discount / 100, status: 'draft', created: today() });
      save(); break;
    }
    case 'entity': Object.assign(data.company, { name: d.name.trim(), entityType: d.entityType, state: d.state.trim(), fileNumber: d.fileNumber.trim(), incorporated: d.incorporated, ein: d.ein.trim(), representative: d.representative.trim(), phone: d.phone.trim(), address: d.address.trim() }); save(); go('entity'); return;
    case 'agent': data.company.agent = { name: d.name.trim(), address: d.address.trim(), through: d.through || '' }; save(); go('entity'); return;
    case 'filing': { const fl = data.company.filings || (data.company.filings = []); const y = +d.year; const i = fl.findIndex(x => +x.year === y); const rec = { id: i >= 0 ? fl[i].id : uid('fil'), year: y, filedOn: d.filedOn, amount: +d.amount || 0 }; if (i >= 0) fl[i] = rec; else fl.push(rec); fl.sort((x, z) => x.year - z.year); save(); break; }
    case 'task-add':(data.tasks || (data.tasks = [])).push({ id: uid('task'), title: d.title.trim(), date: d.date, done: false }); save(); break;
    case 'issue': {
      if (!d.holderId) return err('Choose a stakeholder.');
      const st = deriveState(data, '9999-12-31'); const cls = data.classes.find(c => c.id === d.classId);
      const issued = st.certs.filter(c => c.classId === cls.id).reduce((a, c) => a + c.shares, 0);
      const poolIds = st.pools.filter(p => p.classId === cls.id).map(p => p.id);
      const reserved = st.pools.filter(p => p.classId === cls.id).reduce((a, p) => a + p.reservedTotal, 0)
        - st.grants.filter(g => poolIds.includes(g.poolId)).reduce((a, g) => a + g.exercised, 0);
      if (issued + reserved + +d.shares > cls.authorized) return err(`Not enough authorized ${cls.name}: ${num(cls.authorized - issued - reserved)} left after the plan reserve.`);
      if (+d.vestMonths > 0 && (+d.vestCliff || 0) > +d.vestMonths) return err('The cliff cannot be longer than the vesting period.');
      addTx({ type: 'issue', date: d.date, holderId: d.holderId, classId: d.classId, shares: +d.shares, price: +d.price, ...(+d.vestMonths > 0 ? { vesting: { months: +d.vestMonths, cliff: +d.vestCliff || 0, ...accelFromForm(d) } } : {}) }); break;
    }
    case 'grant': {
      if (!d.holderId) return err('Choose a stakeholder.');
      const type = d.awardType || 'ISO';
      const st = deriveState(data, '9999-12-31'); const p = d.poolId ? st.pools.find(x => x.id === d.poolId) : null;
      if (type !== 'WARRANT' && !p) return err('Choose the plan this award comes from.');
      if (p && +d.shares > p.available) return err(`Only ${num(p.available)} are available in ${p.name}.`);
      if (['ISO', 'NSO', 'SAR'].includes(type) && !(+d.strike > 0)) return err('Enter the exercise or base price.');
      const full = !!d.noVesting;
      if (!full && !(+d.months >= 1)) return err('Vesting must last at least one month, or tick "Fully vested at grant".');
      if (d.expiresOn && d.expiresOn <= d.date) return err('The expiry date must be after the grant date.');
      const tpl = vestingTemplates(data).find(x => x.id === d.vestingTemplateId);
      const fmvCheck = checkGrantStrike(data, { date: d.date, strike: +d.strike || 0, awardType: type, overrideReason: d.fmvOverride });
      if (!fmvCheck.ok) { app.querySelector('[name="fmvOverride"]')?.focus(); return err(fmvCheck.message); }
      addTx({ type: 'grant', date: d.date, label: d.label, holderId: d.holderId, poolId: d.poolId || '', ...(type === 'WARRANT' ? { classId: d.classId } : {}), awardType: type, optionType: type, shares: +d.shares, strike: +d.strike || 0,
        vestStart: d.vestStart || d.date, months: full ? 0 : +d.months, cliffMonths: full ? 0 : +d.cliffMonths || 0, every: +d.every || 1, acceleration: d.acceleration || 'none', ...(d.acceleration && d.acceleration !== 'none' ? { accelPct: +d.accelPct || 100, doubleTriggerWindowMonths: d.doubleTriggerWindowMonths === '' ? 12 : +d.doubleTriggerWindowMonths, preWindowMonths: d.preWindowMonths === '' ? 3 : +d.preWindowMonths } : {}), ...(d.accelIfNotAssumed ? { accelIfNotAssumed: true } : {}), ...(tpl ? { vestingTemplateId: tpl.id } : {}),
        ...(d.expiresOn ? { expiresOn: d.expiresOn } : {}), ...(type === 'SAR' ? { settleIn: d.settleIn || 'cash' } : {}),
        ...(fmvCheck.override ? { fmvOverride: { ...fmvCheck.override, by: user.email, at: new Date().toISOString() } } : {}) }); break;
    }
    case 'exercise': {
      const g = deriveState(data, d.date).grants.find(x => x.id === f.dataset.id);
      if (!g || !(+d.shares > 0)) return err('Enter how many to exercise.');
      if (g.expired) return err('This award has expired.');
      if (+d.shares > g.exercisable) return err(`Only ${num(g.exercisable)} can be exercised on ${d.date}.`);
      const tx = { type: 'exercise', date: d.date, grantId: g.id, shares: +d.shares };
      if (g.awardType === 'SAR') {
        const fv = +d.fmv > 0 ? +d.fmv : fmvAt(data, d.date)?.value;
        if (!(fv > 0)) return err('Enter the value per share: there is no 409A value on record for that date.');
        Object.assign(tx, { fmv: fv, settleIn: d.settleIn || 'cash' });
      }
      addTx(tx); break;
    }
    case 'settle': {
      const g = deriveState(data, d.date).grants.find(x => x.id === f.dataset.id);
      if (!g || !(+d.shares > 0) || +d.shares > g.exercisable) return err(`Only ${num(g ? g.exercisable : 0)} units have vested and can be settled on ${d.date}.`);
      addTx({ type: 'settle', date: d.date, grantId: g.id, shares: +d.shares }); break;
    }
    case 'forfeit': {
      const g = deriveState(data, d.date).grants.find(x => x.id === f.dataset.id);
      if (!g || !(+d.shares > 0) || +d.shares > g.outstanding) return err(`Enter between 1 and ${num(g ? g.outstanding : 0)} units.`);
      if (!await sure(`Give up ${num(+d.shares)} units of ${g.label}? They go back to the plan.`)) return;
      addTx({ type: 'forfeit', date: d.date, grantId: g.id, shares: +d.shares, reason: (d.reason || '').trim() }); break;
    }
    case 'repurchase': {
      const c = deriveState(data, d.date).certs.find(x => x.id === f.dataset.id);
      if (!c || !c.restricted || !(+d.shares > 0) || +d.shares > c.unvested) return err(`Enter between 1 and ${num(c ? c.unvested || 0 : 0)} unvested shares.`);
      addTx({ type: 'repurchase', date: d.date, certId: c.id, shares: +d.shares, ...(d.price !== '' && d.price != null ? { price: +d.price } : {}), terminated: !!d.terminated, ...(d.terminated ? { terminationReason: d.terminationReason || 'other' } : {}), reason: (d.reason || '').trim() }); break;
    }
    case 'vest-amend': {
      const iss = effectiveLedger(data).find(e => e.id === f.dataset.id && e.type === 'issue');
      if (!iss) return err('Vesting terms can be edited on shares that came from an issue entry.');
      if (!(+d.months >= 1)) return err('Vesting must last at least one month.');
      if ((+d.cliffMonths || 0) > +d.months) return err('The cliff cannot be longer than the vesting period.');
      const cur = deriveState(data, '9999-12-31').allCerts.find(x => x.id === iss.id);
      addTx({ type: 'vesting_amend', date: iss.date, certId: iss.id, restricted: { vestStart: d.vestStart || iss.date, months: +d.months, cliffMonths: +d.cliffMonths || 0, every: cur?.restricted?.every || 1, ...accelFromForm(d) }, note: 'Vesting terms edited' }); break;
    }
    case 'cert-terminate': {
      const c = deriveState(data, d.date).certs.find(x => x.id === f.dataset.id);
      if (!c || !c.restricted) return err('Choose restricted shares that are outstanding on that date.');
      if (c.restricted.terminatedOn) return err('A departure is already recorded for these shares.');
      if (!await sure('Record this departure? Vesting stops on that date.')) return;
      addTx({ type: 'terminate', date: d.date, certId: c.id, reason: d.reason || 'other' }); break;
    }
    case 'vt-add': {
      const t = { id: uid('vt'), name: d.name.trim(), months: +d.months, cliffMonths: +d.cliffMonths || 0, every: +d.every || 1, acceleration: d.acceleration || 'none' };
      const m = checkVestingTemplate(t); if (m) { const e = app.querySelector('#vterr'); if (e) e.textContent = m; return; }
      data.vestingTemplates = [...vestingTemplates(data), t]; save(); break;
    }
    case 'secsearch': location.hash = '#/manage?' + new URLSearchParams({ tab: d.tab || 'all', ...(d.q.trim() ? { q: d.q.trim() } : {}) }).toString(); return;
    case 'e83-save': {
      const txId = f.dataset.tx; const pk = (data.packets || []).find(x => x.txId === txId && !x.voided);
      if (pk) pk.election83b = { ...(pk.election83b || {}), mailedOn: d.filedOn || '', tracking: (d.tracking || '').trim(), proofSaved: !!d.proofSaved };
      else {
        const list = data.elections83b || (data.elections83b = []); let r = list.find(x => x.txId === txId);
        if (!r) { r = { id: uid('e83'), txId }; list.push(r); }
        Object.assign(r, { filedOn: d.filedOn || '', tracking: (d.tracking || '').trim(), proofSaved: !!d.proofSaved, notNeeded: !!d.notNeeded });
      }
      save(); break;
    }
    case 'e83-add': { if (!d.txId) return; const list = data.elections83b || (data.elections83b = []); if (!list.some(x => x.txId === d.txId)) list.push({ id: uid('e83'), txId: d.txId }); save(); break; }
    case 'sale-preview': { salePrev.cocDate = d.cocDate; salePrev.acquirerAssumes = !!d.assumes; if (d.holderId && d.tDate) salePrev.terminations.push({ holderId: d.holderId, date: d.tDate, reason: d.reason || 'other' }); render(); return; }
    case 'coc': if (!await sure('Record the sale of the company? Acceleration terms apply from this date.')) return; addTx({ type: 'change_of_control', date: d.date, note: d.note || '', acquirerAssumes: !!d.assumes }); break;
    case 'terminate': if (!await sure('Terminate service for this grant?')) return; addTx({ type: 'terminate', date: d.date, grantId: f.dataset.id, reason: d.reason || 'other' }); break;
    case 'safe': {
      if (!d.holderId) return alert('Choose an investor.');
      const note = d.kind === 'note';
      if (note && d.maturity && d.maturity <= d.date) return alert('The maturity date must be after the note date.');
      const prefix = note ? 'NOTE-' : 'SAFE-';
      const n = data.ledger.filter(t => t.type === 'safe' && (t.kind === 'note') === note).length + 1;
      addTx({ type: 'safe', kind: note ? 'note' : 'safe', date: d.date, holderId: d.holderId, amount: +d.amount, cap: +d.cap || 0, discount: (+d.discount || 0) / 100, rate: note ? (+d.rate || 0) / 100 : 0, maturity: note ? d.maturity || '' : '', label: prefix + n, proRata: !!d.proRata, mfn: !!d.mfn });
      break;
    }
    case 'comp-input': return;
    case 'fmv-add': try { recordFmv(data, { type: d.type, value: d.value, date: d.date, appraiser: d.appraiser, reportDate: d.reportDate, note: d.source, id: uid('fmv'), by: user.email, recordedAt: new Date().toISOString() }); } catch (e) { return err(e.message); } save(); break;
    case 'wait-save': {
      const p = { holderId: d.holderId, form: d.form === 'shares' ? 'shares' : 'options', shares: +d.shares, agreedOn: d.agreedOn, waitMonths: +d.waitMonths, months: +d.months, cliffMonths: +d.cliffMonths, every: 1, agreement: (d.agreement || '').trim(), note: (d.note || '').trim() };
      if (p.form === 'shares') p.classId = d.classId; else p.poolId = d.poolId;
      const problem = checkPromise(data, p); if (problem) return alert(problem);
      const list = data.promised || (data.promised = []), i = list.findIndex(x => x.id === f.dataset.id);
      if (f.dataset.id && (i < 0 || !['waiting', 'ready'].includes(promisedEquity(data, today())[i].status))) return alert('This promise can no longer be edited.');
      if (i >= 0) { const { id, created, by, every, acceleration, accelPct, importedFrom } = list[i]; list[i] = { id, created, by, ...p, every: every || 1, ...(acceleration ? { acceleration, accelPct } : {}), ...(importedFrom ? { importedFrom } : {}) }; } else list.push({ id: uid('prm'), created: new Date().toISOString(), by: user.email, ...p });
      save(); toast(i >= 0 ? 'Saved.' : 'Added to equity in waiting.'); if (i >= 0) { go('waiting'); return; } break;
    }
    case 'dr-new': {
      const s = { id: uid('draft'), name: d.name.trim(), kind: d.kind === 'shares' ? 'shares' : 'options', status: 'draft', rows: [], created: new Date().toISOString(), updated: new Date().toISOString() };
      drafts().push(s); save(); go('draft/' + s.id); return;
    }
    case 'dr-row': {
      const s = drafts().find(x => x.id === f.dataset.id); if (!s || s.status !== 'draft') return;
      if (!d.holderId) return alert('Choose a stakeholder.');
      s.rows.push(s.kind === 'shares'
        ? { holderId: d.holderId, classId: d.classId, shares: +d.shares, price: +d.price }
        : { holderId: d.holderId, poolId: d.poolId, shares: +d.shares, strike: +d.strike, optionType: d.optionType, vestStart: d.vestStart, months: +d.months, cliffMonths: +d.cliffMonths, every: +d.every || 1 });
      s.updated = new Date().toISOString(); save(); break;
    }
    case 'dr-issue': {
      const s = drafts().find(x => x.id === f.dataset.id); if (!s || s.status !== 'approved') return;
      const problems = checkDraftSet(data, s); if (problems.length) return alert(problems.join('\n'));
      const fmvChecks = s.kind === 'options' ? s.rows.map(r => checkGrantStrike(data, { date: d.date, strike: +r.strike || 0, awardType: r.optionType || 'ISO', overrideReason: d.fmvOverride })) : [];
      const blocked = fmvChecks.find(c => !c.ok); if (blocked) { app.querySelector('[name="fmvOverride"]')?.focus(); return alert(blocked.message); }
      if (!await sure(`Issue ${s.rows.length} row${s.rows.length === 1 ? '' : 's'} to the ledger on ${d.date}?`)) return;
      const issuedIds = [];
      draftSetEntries(data, s, d.date).forEach((e, i) => data.ledger.push({ id: (issuedIds[i] = uid('tx')), recorded: new Date().toISOString(), by: user.email, ...e, ...(fmvChecks[i]?.override ? { fmvOverride: { ...fmvChecks[i].override, by: user.email, at: new Date().toISOString() } } : {}) }));
      s.status = 'issued'; s.issuedOn = d.date; s.updated = new Date().toISOString();
      recordDecision(data, { actor: actorOf(user), action: 'issued', source: 'draft-set', summary: `Issued ${s.name}: ${s.rows.length} row${s.rows.length === 1 ? '' : 's'} to the ledger on ${d.date}`, ledgerIds: issuedIds, docIds: [s.id] });
      save(); break;
    }
    case 'company': Object.assign(data.company, d); save(); break;
    case 'cls': data.classes.push({ id: uid('cls'), name: d.name, kind: d.kind, prefix: d.prefix || undefined, authorized: +d.authorized, issuePrice: +d.issuePrice, liqPref: +d.liqPref, participating: !!d.participating, participationCap: +d.participationCap, seniority: +d.seniority, conversionRatio: +d.conversionRatio || 1, par: +d.par || 0, proRata: d.kind === 'preferred' && !!d.proRata, infoRights: d.kind === 'preferred' && !!d.infoRights, majorInvestorMin: +d.majorInvestorMin || 0 }); save(); break;
    case 'board-add': (data.board || (data.board = { seats: [] })).seats.push({ id: uid('seat'), label: d.label.trim(), electedBy: d.electedBy, directorId: d.directorId || null, since: d.since || '' }); save(); break;
    case 'board-seat': { const s = (data.board?.seats || []).find(x => x.id === f.dataset.id); if (s) { Object.assign(s, { label: (d.label || s.label).trim(), electedBy: d.electedBy, directorId: d.directorId || null, since: d.since || '' }); save(); } break; }
    case 'protective': data.company.protective = { threshold: +d.threshold || 50, actions: new FormData(f).getAll('actions') }; save(); break;
    case 'info-terms': data.company.infoTerms = { annualDays: Math.max(1, +d.annualDays || INFO_TERMS.annualDays), quarterlyDays: Math.max(1, +d.quarterlyDays || INFO_TERMS.quarterlyDays), budget: !!d.budget }; save(); break;
    case 'info-sent': (data.company.infoSent || (data.company.infoSent = {}))[f.dataset.id] = d.date || today(); save(); break;
    case 'cls-pr': { const k = data.classes.find(x => x.id === f.dataset.id); if (k) { k.proRata = !!d.proRata; k.infoRights = !!d.infoRights; k.majorInvestorMin = Math.max(0, +d.min || 0); save(); } break; }
    case 'poolinc': addTx({ type: 'pool', date: d.date, poolId: d.poolId, shares: +d.shares }); break;
    case 'transfer': addTx({ type: 'transfer', date: d.date, certId: f.dataset.id, toHolderId: d.toHolderId, shares: +d.shares }); break;
    default: return;
  }
  render();
  if (!QUIET_FORMS.has(kind)) toast(SAVED[kind] || 'Saved.');
});

function transferDialog(certId) {
  const c = deriveState(data, '9999-12-31').certs.find(x => x.id === certId);
  if (!c) return;
  showDialog(`<section class="card"><h2>Transfer from ${esc(c.label)}</h2><form class="grid-form" data-form="transfer" data-id="${c.id}"><p class="muted">${holderName(c.holderId)} holds ${num(c.shares)} shares on this certificate. Moving part of them issues a balance certificate for the rest.</p><label>To<select name="toHolderId" required>${holderOptions()}</select></label><label>Shares (max ${num(c.shares)})<input name="shares" type="number" min="1" max="${c.shares}" value="${c.shares}"></label><label>Date<input name="date" type="date" value="${today()}"></label><button class="btn primary">Transfer</button></form></section>`);
}

async function applyRound() {
  const st = deriveState(data, ui.asOf); const f = ui.roundForm;
  const r = modelRound(data, st, { preMoney: +f.preMoney, investment: +f.investment, targetPoolPct: f.targetPoolPct / 100, includeSafes: f.includeSafes });
  if (!await sure(`Close the round at ${price(r.price)} per share?`)) return;
  const sen = Math.max(0, ...data.classes.map(c => c.seniority || 0)) + 1;
  const shares = r.newShares + r.safes.reduce((a, s) => a + s.shares, 0);
  const cls = { id: uid('cls'), name: f.className, kind: 'preferred', authorized: shares, issuePrice: +r.price.toFixed(6), liqPref: 1, participating: false, participationCap: 0, seniority: sen, conversionRatio: 1 };
  data.classes.push(cls);
  let inv = data.stakeholders.find(s => s.name === f.investor);
  if (!inv) { inv = { id: uid('sh'), name: f.investor, type: 'entity', relationship: 'investor', email: '' }; data.stakeholders.push(inv); }
  const date = today();
  if (r.poolAdd > 0) addTx({ type: 'pool', date, poolId: data.pools[0].id, shares: r.poolAdd, note: f.className + ' pool top-up' });
  for (const s of r.safes.filter(x => x.shares > 0)) {
    addTx({ type: 'issue', date, holderId: s.safe.holderId, classId: cls.id, shares: s.shares, price: +s.price.toFixed(6), source: 'SAFE conversion' });
    addTx({ type: 'safe_convert', date, safeId: s.safe.id, shares: s.shares });
  }
  const pr = proRataRights(data, st, r);
  const take = f.proRataTake && pr.rows.length;
  if (take) for (const x of pr.rows) if (x.maxShares > 0) addTx({ type: 'issue', date, holderId: x.holderId, classId: cls.id, shares: x.maxShares, price: +r.price.toFixed(6), note: f.className + ' (pro-rata)' });
  const leadShares = take ? pr.leadShares : r.newShares;
  const lead = { type: 'issue', date, holderId: inv.id, classId: cls.id, shares: leadShares };
  if (leadShares > 0) addTx({ ...lead, price: +r.price.toFixed(6), note: f.className });
  ui.asOf = today();
  go('captable');
}

// The three spreadsheets under Documents, as text: also what a package puts in its zip.
const csvOf = (head, rows) => [head, ...rows].map(l => l.map(v => `"${String(v ?? '').replace(/"/g, '""')}"`).join(',')).join('\n');
function captableCsv() {
  const st = deriveState(data, ui.asOf); const ct = capTable(data, st);
  const head = ['Stakeholder', ...data.classes.map(c => c.name), 'Options', 'Fully diluted', '% fully diluted'];
  const name = (id) => data.stakeholders.find(s => s.id === id)?.name || '';
  return csvOf(head, [...ct.rows.map(r => [name(r.holderId), ...data.classes.map(c => r.byClass[c.id] || 0), r.options, r.fd, (r.pctFD * 100).toFixed(4)]), ['Available pool', ...data.classes.map(() => ''), ct.poolAvailable, ct.poolAvailable, (ct.poolAvailable / ct.fullyDiluted * 100).toFixed(4)]]);
}
const STAKEHOLDER_CSV = () => { const st = deriveState(data, ui.asOf); return ['stakeholders.csv', ['Name', 'Email', 'Type', 'Relationship', 'Job title', 'Employee ID', 'Cost center', 'Access'], data.stakeholders.map(s => [s.name, s.email, s.type, s.relationship, s.title, s.employeeId, s.costCenter, accessStatus(data, st, s).label])]; };
const LEDGER_CSV = () => ['ledger.csv', ['Date', 'Event', 'Detail', 'Note', 'Recorded'], [...data.ledger].sort((a, b) => a.date.localeCompare(b.date)).map(t => [t.date, TX[t.type] || t.type, plain(txDetail(t)), t.note || '', t.recorded || ''])];
const reportCsv = (name) => name === 'captable' ? captableCsv() : csvOf(...(name === 'ledger' ? LEDGER_CSV() : STAKEHOLDER_CSV()).slice(1));
function downloadCSV() { download(`ownership-${ui.asOf}.csv`, captableCsv(), 'text/csv'); }

// ---------------- Packages ----------------
// The page is packagesUi.js; this gives it the open company, the as-of date, the document generators and the sources.
function ensureUploads() {
  const key = user.email + '|' + (serverMode() ? currentCompany()?.id || '' : 'local');
  if (uploads.key !== key) { uploads.key = key; uploads.list = null; uploads.error = ''; loadUploads(key); }
}
// What the catalog needs. Unless the EIN is included, documents are generated from a copy of the data with the EIN removed
// (and packages.js scrubs what is left); the originals are never touched.
function pkgCatalogCtx(includeEin) {
  const real = data; let safe = null;
  const view = () => includeEin ? real : (safe ||= exportableData(real));
  const withView = (fn) => { if (includeEin) return fn(); const keep = data; data = view(); try { return fn(); } finally { data = keep; } };
  return {
    data: real, asOf: ui.asOf, today: today(),
    html: (kind, id) => withView(() => genHtml(kind, id)?.html ?? null),
    csv: (name) => withView(() => reportCsv(name)),
    ocf: () => JSON.stringify(toOCF(view(), { asOf: ui.asOf }), null, 2),
    signedImports: (uploads.signed || []).filter(s => s.status === 'filed').map(s => ({ ...s, holderIds: linksFor(data, s.id).filter(l => l.kind === 'stakeholder').map(l => l.refId) })),
    loadImported: async (id, kind) => new Uint8Array(await (await signedCtx().store.file(id, kind)).blob.arrayBuffer()),
    uploads: uploads.list && uploads.list.map(d => ({ ...d, holderIds: holdersOfDoc(data, d.id) })), loadUpload: async (id) => new Uint8Array(await (await docCtx().store.file(id)).blob.arrayBuffer()),
    envelopes: sigEnvs(), loadSigned: (id, kind) => fetchSignedBytes(id, kind),
  };
}
async function openPackagePage(p) {
  try {
    const cc = pkgCatalogCtx(!!p.includeEin); const { found } = resolveItems(p, buildCatalog(cc).entries);
    const gen = found.filter(e => e.source === 'generated');
    if (!gen.length) return toast('This package has no generated documents to put on one page.', 'info');
    const sections = []; for (const e of gen) sections.push({ title: e.title, html: await e.load() });
    showHtml(dataRoomDoc(p.includeEin ? data : exportableData(data), { name: p.name, updated: p.updatedAt }, sections), p.name);
    if (gen.length < found.length) toast(`${found.length - gen.length} uploaded, signed or report file${found.length - gen.length === 1 ? '' : 's'} are only in the zip.`, 'info');
  } catch (e) { toast(e?.message || 'Could not open the package.', 'error'); }
}
function pkgCtx() {
  const cur = serverMode() ? currentCompany() : null;
  return {
    data, user, role: serverMode() ? currentRole() : 'owner', serverMode: serverMode(), companyId: cur?.id, root: app, asOfBar,
    save, render: () => render(), toast, sure, openModal: (o) => openModal({ root: app, ...o }), openDrawer: (o) => openDrawer({ root: app, ...o }), closeOverlays, downloadBytes,
    catalogCtx: pkgCatalogCtx, ensureUploads, uploadsLoading: () => uploads.list === null && !uploads.error, printPage: openPackagePage,
    api: cur ? { list: (pid) => pkgShareList(cur.id, pid), create: (b) => pkgShareCreate(cur.id, b), file: (sid, bytes) => pkgShareFile(cur.id, sid, bytes), revoke: (sid) => pkgShareRevoke(cur.id, sid) } : null,
  };
}
function packagesView() { return packagesPage(pkgCtx()); }
function downloadRows(name, head, rows) {
  download(name, [head, ...rows].map(l => l.map(v => `"${String(v ?? '').replace(/"/g, '""')}"`).join(',')).join('\n'), 'text/csv');
}
function plain(html) { const d = document.createElement('div'); d.innerHTML = html; return d.textContent; }
function shFields(d) {
  return { name: d.name.trim(), email: (d.email || '').trim(), type: d.type, relationship: d.relationship, title: d.title || '', employeeId: d.employeeId || '', costCenter: d.costCenter || '', address: d.address || '' };
}
async function mergeInto(keepId, dropId) {
  const keep = data.stakeholders.find(s => s.id === keepId), drop = data.stakeholders.find(s => s.id === dropId);
  if (!keep || !drop || !await sure(`Merge ${drop.name} into ${keep.name}? Everything held by ${drop.name} moves to ${keep.name} and the ${drop.name} record is removed.`)) return;
  data = mergeStakeholders(data, keepId, dropId, { by: user.email }); save(); go('stakeholder/' + keepId); render();
}
// Open a generated document in a new tab; if pop-ups are blocked, download it instead.
function showHtml(html, title) {
  const url = URL.createObjectURL(new Blob([html], { type: 'text/html' }));
  const w = window.open(url, '_blank');
  if (!w) { const a = document.createElement('a'); a.href = url; a.download = (title || 'document').replace(/[^\w.-]+/g, '-') + '.html'; a.click(); }
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}
// The HTML of one generated document: { html, title }, or null. The Documents page opens it in a tab; packages put it in a zip.
function genHtml(kind, id) {
  const pack = (html, title) => ({ html, title });
  const st = deriveState(data, ui.asOf);
  if (kind === 'cert') { const c = st.certs.find(x => x.id === id); if (c) return pack(certificateDoc(data, c, data.classes.find(k => k.id === c.classId)), c.label); }
  else if (kind === 'grant') { const g = st.grants.find(x => x.id === id); if (g) return pack(grantNoticeDoc(data, g, vestingSchedule(g, st.changesOfControl), data.pools.find(p => p.id === g.poolId)?.name), g.label); }
  else if (kind === 'safe') { const s = st.safes.find(x => x.id === id); if (s) return pack(convertibleDoc(data, s), s.label); }
  else if (kind === 'consent') {
    const s = drafts().find(x => x.id === id); if (!s) return;
    const describe = (r) => s.kind === 'options' ? `${r.optionType}, ${r.months} months vesting${r.cliffMonths ? `, ${r.cliffMonths}-month cliff` : ''}, from ${r.vestStart}; ${data.pools.find(p => p.id === r.poolId)?.name || ''}` : `${data.classes.find(c => c.id === r.classId)?.name || ''}, ${money(r.shares * r.price, 2)} paid`;
    return pack(boardConsentDoc(data, s, describe), s.name);
  }
  else if (kind === '3921') { const r = form3921(data, comp.year)[+id]; if (r) return pack(form3921Doc(data, r, data.stakeholders.find(s => s.id === r.holderId)), 'form-3921'); }
  else if (kind === 'incumbency') {
    const total = st.certs.reduce((a, c) => a + c.shares, 0); const by = {};
    for (const c of st.certs) by[c.holderId] = (by[c.holderId] || 0) + c.shares;
    const rows = Object.entries(by).map(([holderId, shares]) => ({ holderId, shares, pct: total ? shares / total : 0 })).sort((a, b) => b.shares - a.shares);
    return pack(incumbencyDoc(data, rows, ui.asOf), 'incumbency');
  }
  else if (kind === 'minutes') {
    const y = String(id);
    const activity = effectiveLedger(data).filter(t => t.date.startsWith(y)).sort((a, b) => a.date.localeCompare(b.date)).map(t => ({ date: t.date, text: `${TX[t.type] || t.type}: ${plain(txDetail(t))}` }));
    return pack(minutesDoc(data, y, activity), 'minutes-' + y);
  }
  else if (kind === 'saved') { const d = (data.documents || []).find(x => x.id === id); const t = d && TEMPLATES.find(x => x.id === d.templateId); if (t) return pack(renderTemplate(data, t, d.values), d.title); }
  else if (kind === 'room') { const sec = roomSection(id); if (sec) return pack(page(sec.title, `<h1>${esc(sec.title)}</h1><p class="sub">${esc(data.company.name)}</p>${sec.html}`), sec.title); }
  else if (kind === 'pkt') { const [pid, key] = String(id).split(':'); const p = (data.packets || []).find(x => x.id === pid); if (p) return pack(packetDoc(p, key), key); }
  else if (kind === 'wconsent') { const c = (data.consents || []).find(x => x.id === id); if (c) return pack(writtenConsentDoc(data, c, consentTally(data, st, c), hid => data.stakeholders.find(x => x.id === hid)?.name || 'Unknown'), c.title); }
  else if (kind === 'update') { const u = (data.updates || []).find(x => x.id === id); if (u) return pack(investorUpdateDoc(data, u, u.metrics ? updateMetrics() : []), u.subject); }
  else if (kind === 'val') { const r = (data.valuationRuns || []).find(x => x.id === id); if (r) return pack(valuationReportHtml(data, r, { preparedOn: today() }), 'valuation-draft-report'); }
  return null;
}
function openDoc(kind, id) { const g = genHtml(kind, id); if (g) showHtml(g.html, g.title); }
// A rejected import leaves no ledger change, so its decision is written here; accepted ones are written where the data changes.
function logRejection({ source, summary }) {
  if (!user || !data) return;
  try { recordDecision(data, { actor: actorOf(user), action: 'rejected', source, summary }); save(); } catch { /* read-only: the record is a convenience, the discard already happened */ }
}
// Import from Open Cap Table Format. A new company is the default; adding to this one needs an explicit choice.
function startOcfImport(pending = null) {
  if (!user || !data) return;
  openOcfImport({
    data, user, canWrite: storeCanWrite(), serverMode: serverMode(),
    newCompany: async (name, co) => { await storeCreateCompany(name, co); resetAccountUi(); portalLoaded = null; ui.expanded.clear(); go('dashboard'); render(); },
    merge: async (draft, meta) => {
      applyDraftToData(data, draft, meta, { by: user.email, format: meta.format });
      save(); render();
      if (!serverMode()) return true;
      await storeFlush(); // an assistant's pending import is only marked accepted once the change is really saved
      return syncStatus().state === 'saved';
    },
    download: (name, text) => download(name, text, 'application/json'),
    reject: logRejection,
  }, pending);
}
// Pending imports (staged by an AI assistant): open one in the same drawer; accepting applies it like a file import.
async function reviewPendingImport(importId) {
  if (!user || !data) return;
  const cur = currentCompany(); if (!cur) return;
  try {
    const imp = await pendingImport(cur.id, importId);
    if (imp.kind === 'signed') { await openSignedReview(signedCtx(), { ...imp, id: importId }); return; }
    if (imp.kind === 'formation') { await openFormationReview(formationCtx(), { ...imp, id: importId }); return; }
    startOcfImport({ ...imp, companyId: cur.id, accept: async () => { await acceptPendingImport(cur.id, importId); refreshPendingImports(); }, discard: async () => { await discardPendingImport(cur.id, importId); refreshPendingImports(); } });
  } catch (e) { toast(e.message || 'Could not open the pending import.', 'error'); }
}
function download(name, text, type) {
  const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([text], { type })); a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  toast(`Downloaded ${name}`, 'info');
}

// ---------------- Document import ----------------
// Upload a PDF or image, read it in the browser, review the fields and the proposed changes, apply on confirmation, and
// file the original (encrypted per company on the server, or in IndexedDB in a browser-only account).
const uploads = { key: null, list: null, error: '', signed: null, signedError: '' };
// Signed envelopes imported from other SignuDoc instances (SIGNED-IMPORT.md).
function signedCtx() {
  const cur = serverMode() ? currentCompany() : null;
  const writable = storeCanWrite(), d = docCtx();
  return {
    getData: d.getData, user, canWrite: writable, serverMode: serverMode(), companyId: cur?.id,
    store: createSignedStore({ serverMode: serverMode(), companyId: cur?.id, canWrite: writable, owner: user.email }),
    applyToData: d.applyToData, onDone: () => { uploads.key = null; refreshPendingImports(); render(); }, reject: logRejection,
  };
}
// Formation provider import (FORMATION-IMPORT.md): the record and its document set.
function formationCtx() {
  const cur = serverMode() ? currentCompany() : null;
  const d = docCtx();
  return {
    ...d, serverMode: serverMode(), companyId: cur?.id,
    stage: (body) => formationStage(cur.id, body),
    accept: async (id, body) => { await acceptPendingImport(cur.id, id, body); refreshPendingImports(); },
    discard: async (id) => { await discardPendingImport(cur.id, id); refreshPendingImports(); },
    onDone: () => { uploads.key = null; refreshPendingImports?.(); render(); }, reject: logRejection,
  };
}
const startFormationImport = () => { if (!user || !data) return; try { openFormationImport(formationCtx()); } catch (e) { toast(e?.message || 'Could not start the import.', 'error'); } };
const startSignedImport = () => { if (!user || !data) return; try { openSignedImport(signedCtx()); } catch (e) { toast(e?.message || 'Could not start the import.', 'error'); } };
function docCtx() {
  const cur = serverMode() ? currentCompany() : null;
  const writable = storeCanWrite();
  return {
    getData: () => data, user, canWrite: writable, reject: logRejection,
    ai: aiExtractAvailable() ? { extract: aiExtract } : null,
    store: createDocStore({ serverMode: serverMode(), companyId: cur?.id, canWrite: writable, owner: user.email }),
    applyToData: async (fn) => {
      const r = fn(data); save(); render();
      if (serverMode()) { await storeFlush(); const sync = syncStatus();
        const offline = 'The changes could not be saved to the server yet. '
          + 'Check your connection; they are still open in this window.';
        if (sync.state !== 'saved') throw new Error(sync.state === 'refused' ? sync.message : offline); }
      return r;
    },
    onDone: () => { uploads.key = null; render(); },
  };
}
function startDocImport(file, fallbackType = null) { if (!user || !data) return; try { openDocImport(docCtx(), { file, fallbackType }); } catch (e) { toast(e?.message || 'Could not start the import.', 'error'); } }
async function loadUploads(key) {
  try { const list = (await docCtx().store.list()).filter(d => !d.signedImport && d.status !== 'pending'); if (uploads.key === key) { uploads.list = list; uploads.error = ''; } }
  catch (e) { if (uploads.key === key) { uploads.list = []; uploads.error = e?.message || 'Could not load the uploaded documents.'; } }
  try { const s = await signedCtx().store.list(); if (uploads.key === key) { uploads.signed = s; uploads.signedError = ''; } }
  catch (e) { if (uploads.key === key) { uploads.signed = []; uploads.signedError = e?.message || 'Could not load the signed imports.'; } }
  if (uploads.key === key && ['documents', 'packages', 'dataroom'].includes(route()[0])) render();
}
function uploadsSection() {
  ensureUploads();
  const list = uploads.list;
  const body = uploads.error ? `<p class="error" role="alert">${esc(uploads.error)}</p>`
    : list === null ? '<p class="muted">Loading…</p>'
    : !list.length ? '<p class="muted">Nothing uploaded yet. Choose Import a document to read an EIN letter, a certificate of incorporation, a consent, a purchase agreement, an 83(b) election or a SAFE.</p>'
    : `<table><thead><tr><th>File</th><th>Type</th><th>Uploaded</th><th>What was applied</th><th>Signature</th><th><span class="sr">Actions</span></th></tr></thead><tbody>${list.map(d => `<tr${selAttrs(d.id)}><td>${esc(d.filename)}</td><td>${esc(d.typeLabel || d.type)}</td><td>${new Date(d.uploadedAt).toISOString().slice(0, 10)}<span class="muted"> by ${esc(d.uploadedBy || '')}</span></td><td>${d.applied?.length ? esc(d.applied.map(a => a.label).join('; ')) : '<span class="muted">Filed only</span>'}</td><td>${d.mime === 'application/pdf' ? sigCell('upload', d.id) : ''}</td><td>${d.mime === 'application/pdf' && storeCanWrite() && !isOpen(sigFor('upload', d.id)) ? `<button class="btn small primary" data-docimp="sign" data-id="${esc(d.id)}">Send for signature</button> ` : ''}<button class="btn small" data-docimp="open" data-id="${esc(d.id)}">Details</button> <button class="btn small" data-docimp="download" data-id="${esc(d.id)}">Download</button>${sigMenu('upload', d.id) ? ' ' + rowMenu(d.filename, sigMenu('upload', d.id)) : ''}</td></tr>`).join('')}</tbody></table>`;
  return `<section class="card scroll"><div class="row between"><h2>Uploaded documents</h2>${storeCanWrite() ? '<span><button class="btn small" data-docimp="formation">Import a formation record</button> <button class="btn small primary" data-docimp="import">Import a document</button></span>' : ''}</div>
    <p class="muted">The original is kept with the company, encrypted. Fields are read from it and nothing changes until you review and confirm.</p>${body}</section>
  ${signedImportsSection({ canWrite: storeCanWrite() }, uploads.signed, uploads.signedError)}`;
}
app.addEventListener('click', async (ev) => {
  const sg = ev.target.closest('[data-sgi-act]');
  if (sg && user && data && !sg.closest('.overlay, [role="dialog"]')) { await handleSignedAct(signedCtx(), sg, uploads.signed); return; }
  const b = ev.target.closest('[data-docimp]'); if (!b || !user || !data) return;
  const what = b.dataset.docimp;
  if (what === 'import') { startDocImport(null); return; }
  if (what === 'formation') { startFormationImport(); return; }
  const doc = (uploads.list || []).find(x => x.id === b.dataset.id);
  if (what === 'sign' && doc) {
    try {
      const { openPlaceSign } = await import('./placeSignUi.js');
      const file = await docCtx().store.file(doc.id);
      const people = [...(data.company.signatories || []), ...(data.stakeholders || [])].filter(p => p.name && p.email).map(p => ({ name: p.name, email: p.email }));
      await openPlaceSign({ doc, bytes: new Uint8Array(await file.blob.arrayBuffer()), people, send: async (r) => {
        const env = await sendUploadedPdf(data, r); applySignuDoc(data, env); save(); render(); if (serverMode()) requestRefresh();
      } });
    } catch (e) { toast(e?.message || 'Could not open this document.', 'error'); }
  }
  else if (what === 'open' && doc) openDocDetails(docCtx(), doc);
  else if (what === 'download' && doc) { try { const { saveBlob } = await import('./docStore.js'); const x = await docCtx().store.file(doc.id); saveBlob(x.blob, x.filename || doc.filename); } catch (e) { toast(e?.message || 'Download failed.', 'error'); } }
});

// A date picked on a graphic or in the key-date menu moves the one as-of dial.
function setAsOf(date) { const d = date || today(); if (d === ui.asOf) return; ui.asOf = d; render(); toast(d === today() ? 'Reading the table as of today.' : `Reading the table as of ${d}.`); }
app.addEventListener('asof', (ev) => setAsOf(ev.detail));

// Go to a page, then put the cursor where the work starts (opening the form if it is folded away).
function goThen(path, focusSel) {
  go(path);
  if (focusSel) setTimeout(() => { const el = app.querySelector(focusSel); if (!el) return; el.closest('details')?.setAttribute('open', ''); el.scrollIntoView({ block: 'center' }); el.focus(); }, 80);
}
// Everything the command palette can reach: actions first, then pages, people, records and key dates.
function paletteItems() {
  if (!data) return [{ title: 'Companies', group: 'Go to', idle: true, run: () => go('companies') }, { title: `Switch to the ${currentTheme() === 'dark' ? 'light' : 'dark'} theme`, group: 'Actions', idle: true, keys: 'T', run: toggleTheme }, { title: 'Sign out', group: 'Actions', idle: true, run: () => app.querySelector('[data-act="signout"]')?.click() }];
  const st = deriveState(data, ui.asOf); const ct = capTable(data, st);
  const act = (title, run, o = {}) => ({ title, group: 'Actions', run, ...o });
  const items = [
    act('Issue shares', () => goThen('certificates', '[data-form="issue"] select, [data-form="issue"] input'), { idle: true, keywords: 'certificate stock new issuance', boost: 20 }),
    act('Grant options or an award', () => goThen('grants', '[data-form="grant"] select, [data-form="grant"] input'), { idle: true, keywords: 'issue option rsu award vesting', boost: 20 }),
    act('Record a SAFE or note', () => goThen('safes', '[data-form="safe"] select, [data-form="safe"] input'), { idle: true, keywords: 'convertible', boost: 20 }),
    act('Add a stakeholder', () => goThen('stakeholders', '[data-form="stakeholder"] input'), { idle: true, keywords: 'person holder investor employee new' }),
    act('Prepare a draft issuance set', () => go('issue'), { keywords: 'issue batch approve' }),
    act('Add a co-founder', () => go('cofounder'), { keywords: 'founder packet' }),
    act('Model a priced round', () => go('round'), { idle: true, keywords: 'series dilution pre-money' }),
    act('Model SAFE dilution', () => go('safemodel'), { keywords: 'cap discount' }),
    act('Prepare a common stock value estimate (valuation workbench)', () => go('valuation'), { idle: true, keywords: 'valuation 409a fmv fair market value opm backsolve pwerm appraiser dlom draft report package' }),
    act('Prepare a document package (zip for an attorney or investor)', () => go('packages'), { idle: true, keywords: 'packages data room diligence attorney lawyer share send zip manifest disclosure export documents' }),
    act('Send an investor update', () => go('updates')),
    act('Export the ownership table (CSV)', () => downloadCSV(), { keywords: 'download cap table' }),
    act('Export company data (JSON)', () => download('company.json', JSON.stringify(exportableData(data), null, 2), 'application/json'), { keywords: 'download backup' }),
    act('Export company data including tax ID (JSON)', () => download('company-with-tax-id.json', JSON.stringify(exportableData(data, { includeSensitive: true }), null, 2), 'application/json'), { keywords: 'download backup ein' }),
    act('Import a formation record and its documents', () => startFormationImport(), { keywords: 'formation incorporation founders vesting option pool rspa 83(b) certificate bylaws zip folder provider export' }),
    act('Import signed envelopes from another SignuDoc instance', () => startSignedImport(), { keywords: 'signed pdf certificate of completion envelope signudoc pull upload verify hash' }),
    act('Import a document (PDF or image)', () => startDocImport(null), { keywords: 'upload scan ein certificate consent safe 83(b) agreement' }),
    act('Export in Open Cap Format (OCF)', () => downloadOCF(data, { asOf: ui.asOf }), { keywords: 'ocf download' }),
    act('Import Open Cap Table (OCF)', () => startOcfImport(), { keywords: 'ocf upload open cap table format zip json' }),
    ...(ui.asOf !== today() ? [act('Read the table as of today', () => setAsOf(today()), { idle: true, keywords: 'as of date reset now' })] : []),
    act(`Switch to the ${currentTheme() === 'dark' ? 'light' : 'dark'} theme`, toggleTheme, { idle: true, keys: 'T', keywords: 'dark light mode appearance' }),
    act(railState() === 'open' ? 'Collapse the navigation rail' : 'Pin the navigation rail open', toggleRail, { keys: '[', keywords: 'sidebar menu' }),
    act('Show keyboard shortcuts', showHelp, { idle: true, keys: '?', keywords: 'help keys' }),
    act('Customize the overview', () => { go('dashboard'); setTimeout(() => app.querySelector('[data-act="dash-custom"]')?.click(), 80); }, { keywords: 'widgets dashboard' }),
    act('Sign out', () => app.querySelector('[data-act="signout"]')?.click(), { keywords: 'log out' }),
  ];
  for (const [g, pages] of NAV_GROUPS) for (const [p, l] of pages) items.push({ title: l, group: 'Go to', hint: g, keys: GO_KEYS[p] ? 'G ' + GO_KEYS[p].toUpperCase() : '', idle: ['captable', 'documents', 'ledger'].includes(p), run: () => go(p) });
  for (const sh of data.stakeholders) { const r = ct.rows.find(x => x.holderId === sh.id); items.push({ title: sh.name, group: 'Stakeholders', hint: [sh.relationship, r ? pct(r.pctFD) + ' fully diluted' : ''].filter(Boolean).join(' · '), keywords: `${sh.email || ''} ${sh.jobTitle || ''}`, run: () => go('stakeholder/' + sh.id) }); }
  for (const g of st.grants) items.push({ title: `Grant ${g.label}`, group: 'Grants', hint: `${rawName(g.holderId)} · ${num(g.outstanding)} outstanding`, keywords: rawName(g.holderId), run: () => go('grant/' + g.id) });
  for (const r of REPORTS) items.push({ title: r.name, group: 'Reports', hint: r.category, run: () => go('report/' + r.id) });
  for (const t of TEMPLATES) items.push({ title: t.name, group: 'Agreement templates', hint: t.category, run: () => go('template/' + t.id) });
  for (const m of milestoneDates(data).slice(0, 30)) items.push({ title: `As of ${m.date}`, group: 'Key dates', hint: m.label, keywords: 'date history ' + m.label, run: () => setAsOf(m.date) });
  return items;
}
const GO_KEYS = { dashboard: 'o', captable: 'c', stakeholders: 's', grants: 'g', certificates: 'e', safes: 'a', ledger: 'l', documents: 'd', decisions: 'i', reports: 'r', raise: 'f', round: 'm', settings: 'x', valuation: 'v' };
function showHelp() {
  const label = (p) => NAV.find(n => n[0] === p)[1];
  openHelp([
    ['Anywhere', [['Mod K', 'Search pages, people and actions'], ['/', 'The same, with one key'], ['?', 'This sheet'], ['T', 'Dark or light theme'], ['[', 'Pin or collapse the navigation'], ['Esc', 'Close the layer on top']]],
    ['Go to', Object.entries(GO_KEYS).map(([p, k]) => [`G then ${k.toUpperCase()}`, label(p)])],
    ['On the scale', [['← →', 'Step from holder to holder'], ['Home End', 'First and last position'], ['Enter', 'Open the holder']]],
    ['In lists and menus', [['↑ ↓', 'Move'], ['Enter', 'Choose'], ['Tab', 'Next control']]],
    ['Detail pane', [['Enter', 'Open the focused row beside the list'], ['↑ ↓', 'Walk the rows while a pane is open'], ['← → on the divider', 'Resize (Shift for larger steps)'], ['Esc', 'Close the pane']]],
  ]);
}
setHotkeys({
  palette: () => { if (user) openPalette({ items: paletteItems }); },
  closePane: () => { if (user && selId() && !isNarrow()) { app.querySelector(`.content [data-sel="${CSS.escape(selId())}"]`)?.focus(); closePane(); } },
  keys: { '/': () => { if (user) openPalette({ items: paletteItems }); }, '?': () => { if (user) showHelp(); }, t: toggleTheme, '[': toggleRail },
  chords: { g: Object.fromEntries(Object.entries(GO_KEYS).map(([p, k]) => [k, () => { if (user && data) go(p); }])) },
});

installCompanyHandlers(app, { render: () => render(), go, user: () => user, reviewImport: reviewPendingImport, onSwitch: () => { resetDealRooms(); resetValuationUi(); resetPackagesUi(); portalLoaded = null; ui.expanded.clear(); uploads.key = null; } });
initStore().then((mode) => { if (mode === 'server') installSyncBar(render); }).finally(render);
