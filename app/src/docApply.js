// Document import, part 2: turn the reviewed fields of a document into proposed changes to the company, and apply
// the ones the person confirmed.
//
//   proposeChanges(type, fields, data, { filename })  PURE. Reads the company data, changes nothing, returns
//        { items, warnings } where each item is one proposed change: profile updates, share classes, stakeholders,
//        draft issuance sets, equity in waiting, ledger entries, 83(b) marks, deadlines, valuations, signatories. An item that clashes
//        with what the company already has carries a `conflict` and is off by default; an item that cannot be
//        applied carries `blocked` with the reason.
//   applyChanges(data, proposal, { selected, confirmed, by, filename, docId })  mutates `data`. It refuses to run
//        unless confirmed === true, and only applies the items whose ids are in `selected`.
//
// Ledger-changing items (an issue, a SAFE, a plan reserve) are marked `ledger: true`: the UI lists them separately and
// asks for an explicit confirmation before applying, the same way the OCF importer does. A consent's stock issuances and
// option grants never touch the ledger at all: they become draft issuance sets, reviewed and approved on Issue equity.
import { classesAt } from './equityEvents.js';
import { deriveState, uid, normalizeData, promisedEquity, isOpenPromise, checkPromise } from './model.js';
import { recordDecision } from './decisions.js';
import { resolutionRecord } from './conflicts.js';
import { effectiveLedger } from './corrections.js';
import { multiplyMoney } from './money.js';

export const norm = (s) => String(s ?? '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const SUFFIX = /\s(?:inc|incorporated|corp|corporation|llc|co|company|ltd|pbc)$/;
const entityKey = (s) => norm(s).replace(SUFFIX, '');
const classKey = (s) => norm(s).replace(/\sstock$/, '');
const val = (fields, n) => { const f = fields?.[n]; return f && typeof f === 'object' && !Array.isArray(f) && 'value' in f ? f.value : f; };
const has = (v) => v !== undefined && v !== null && v !== '' && !(typeof v === 'number' && !Number.isFinite(v));
const money = (n) => '$' + Number(n).toLocaleString('en-US', { maximumFractionDigits: 6 });
const count = (n) => Number(n).toLocaleString('en-US');
const dateOk = (s) => /^\d{4}-\d{2}-\d{2}$/.test(String(s || ''));

export const findHolder = (data, name) => (data.stakeholders || []).find((s) => norm(s.name) === norm(name)) || null;
export const findClass = (data, name) => (data.classes || []).find((c) => classKey(c.name) === classKey(name)) || null;
export const commonClass = (data) => (data.classes || []).find((c) => c.kind === 'common') || null;
const orgLike = /\b(?:fund|capital|ventures?|partners|llc|l\.l\.c|lp|inc|corp|holdings|angels|trust|group|co)\b/i;

// ---------------------------------------------------------------------------------------------- item builders
export function makeItem(kind, key, o) { return { id: `${kind}:${key}`, kind, label: '', detail: '', conflict: null, blocked: null, same: false, ledger: false, ...o, defaultOn: !(o.conflict || o.blocked || o.same) && o.defaultOn !== false }; }
export const profileItem = (data, path, label, next, { sensitive = false, format = (x) => String(x) } = {}) => {
  const cur = path.split('.').reduce((o, k) => (o == null ? o : o[k]), data);
  const same = has(cur) && String(cur) === String(next);
  const conflict = has(cur) && !same ? `This company has ${format(cur)} on record; the document says ${format(next)}.` : null;
  return makeItem('profile', path, { label, op: { op: 'set', path, value: next }, from: has(cur) ? cur : '', to: next, sensitive, same, conflict, detail: has(cur) && !same ? `Replaces ${sensitive ? 'the value on record' : format(cur)}` : same ? 'Already on record' : 'Not on record yet' });
};
export const checkItem = (key, label, message) => makeItem('check', key, { label, detail: message, conflict: message, op: null, defaultOn: false, checkOnly: true });

// A stakeholder that must be created for a name that is not in the company yet.
export function holderRef(data, name, items, extra = {}) {
  const h = findHolder(data, name);
  if (h) return { found: h, key: h.id };
  const key = norm(name);
  if (!items.some((i) => i.id === `stakeholder:${key}`)) items.push(makeItem('stakeholder', key, { label: `Add stakeholder ${name}`, detail: 'Not in this company yet', op: { op: 'addStakeholder', name, ...extra } }));
  return { found: null, key };
}
export const issuedOf = (data, classId) => deriveState(data, '9999-12-31').certs.filter((c) => c.classId === classId).reduce((a, c) => a + c.shares, 0);

// ---------------------------------------------------------------------------------------------- per type
function einItems(f, data, items, warnings) {
  if (has(val(f, 'ein'))) items.push(profileItem(data, 'company.ein', 'Company EIN', val(f, 'ein'), { sensitive: true, format: (x) => (/^\d{2}-\d{7}$/.test(x) ? '••-•••' + x.slice(-4) : '•••') }));
  if (has(val(f, 'taxForm'))) items.push(profileItem(data, 'company.taxForm', 'Federal tax form', String(val(f, 'taxForm'))));
  const ln = val(f, 'legalName');
  if (has(ln) && has(data.company?.name) && entityKey(ln) !== entityKey(data.company.name)) items.push(checkItem('legalName', 'Legal name differs', `The letter is for "${ln}" but this company is "${data.company.name}". Nothing is changed; check that it is the right company.`));
}
function agentItems(f, data, items) {
  const name = val(f, 'agentName'); if (!has(name)) return;
  const cur = data.company?.agent || {};
  const next = { name, address: has(val(f, 'agentAddress')) ? val(f, 'agentAddress') : cur.address || '', through: cur.through || '', ...(has(val(f, 'effectiveDate')) ? { since: val(f, 'effectiveDate') } : {}) };
  const same = has(cur.name) && norm(cur.name) === norm(name) && norm(cur.address) === norm(next.address);
  const conflict = has(cur.name) && norm(cur.name) !== norm(name) ? `The registered agent on record is ${cur.name}; the document names ${name}.` : null;
  items.push(makeItem('profile', 'company.agent', { label: 'Registered agent', op: { op: 'set', path: 'company.agent', value: next }, from: cur.name || '', to: name, same, conflict, detail: has(cur.name) && !same ? `Replaces ${cur.name}${cur.address ? ', ' + cur.address : ''}` : same ? 'Already on record' : 'No agent on record yet' }));
  const st = val(f, 'state');
  if (has(st) && has(data.company?.state) && norm(st) !== norm(data.company.state)) items.push(checkItem('agentState', 'State differs', `The agent is in ${st} but the company is incorporated in ${data.company.state}.`));
}
export const defaultClass = (name, kind, authorized, par) => {
  const preferred = kind === 'preferred';
  return { id: uid('cls'), name, kind, prefix: preferred ? 'P' + (name.replace(/\b(?:Series|Class|Preferred|Stock)\b/gi, '').trim().slice(0, 1).toUpperCase() || 'P') : 'CS', authorized, issuePrice: par || 0, par: par ?? 0, liqPref: preferred ? 1 : 0, participating: false, participationCap: 0, seniority: preferred ? 1 : 0, conversionRatio: 1 };
};
function charterItems(f, data, items, type) {
  const name = val(f, 'name');
  if (has(name)) { const it = profileItem(data, 'company.name', 'Company name', name); if (it.conflict && entityKey(data.company.name) === entityKey(name)) { it.conflict = null; it.same = false; it.defaultOn = true; it.detail = 'Differs only in punctuation or the corporate suffix'; } items.push(it); }
  if (has(val(f, 'state'))) items.push(profileItem(data, 'company.state', 'State of incorporation', val(f, 'state')));
  if (type === 'charter' && dateOk(val(f, 'filingDate'))) items.push(profileItem(data, 'company.incorporated', 'Date of incorporation', val(f, 'filingDate')));
  if (has(val(f, 'fileNumber'))) items.push(profileItem(data, 'company.fileNumber', 'State file number', String(val(f, 'fileNumber'))));
  for (let n = 1; n <= 8; n++) {
    const cname = val(f, `class${n}_name`), auth = val(f, `class${n}_authorized`);
    if (!has(cname) || !has(auth)) continue;
    const kind = val(f, `class${n}_kind`) === 'preferred' || /preferred/i.test(cname) ? 'preferred' : 'common', par = has(val(f, `class${n}_par`)) ? +val(f, `class${n}_par`) : undefined;
    const cur = findClass(data, cname);
    if (!cur) { items.push(makeItem('class', classKey(cname), { label: `Create class ${cname}`, detail: `${count(auth)} authorized${par != null ? `, par value ${money(par)}` : ''}`, op: { op: 'addClass', cls: defaultClass(cname, kind, +auth, par) } })); continue; }
    const issued = issuedOf(data, cur.id);
    const diffs = [];
    if (+cur.authorized !== +auth) diffs.push(`${count(cur.authorized)} authorized on record, ${count(auth)} in the document`);
    if (par != null && has(cur.par) && +cur.par !== par) diffs.push(`par value ${money(cur.par)} on record, ${money(par)} in the document`);
    const same = !diffs.length && (par == null || has(cur.par) || true);
    const parNew = par != null && !has(cur.par) && !diffs.length;
    let conflict = diffs.length ? `${cur.name}: ${diffs.join('; ')}.` : null;
    if (issued > +auth) conflict = (conflict ? conflict + ' ' : `${cur.name}: `) + `${count(issued)} shares are already issued, more than the ${count(auth)} authorized.`;
    items.push(makeItem('class', classKey(cname), { label: `${same && !parNew ? 'Class' : 'Update class'} ${cur.name}`, detail: same && !parNew ? 'Already matches' : diffs.join('; ') || 'Sets the par value', op: { op: 'updateClass', id: cur.id, authorized: +auth, ...(par != null ? { par } : {}) }, same: same && !parNew, conflict }));
  }
}
function franchiseItems(f, data, items, warnings) {
  const due = val(f, 'dueDate'), year = val(f, 'taxYear'), amount = val(f, 'amount');
  if (dateOk(due)) {
    const title = `Delaware franchise tax${has(year) ? ' ' + year : ''}${has(amount) ? ': pay ' + money(amount) : ''}`;
    const dup = (data.tasks || []).some((t) => t.date === due && /franchise tax/i.test(t.title));
    items.push(makeItem('task', due, { label: 'Add a deadline', detail: `${due}: ${title}`, op: { op: 'addTask', date: due, title }, same: dup }));
    if (due < new Date().toISOString().slice(0, 10) && !dup) warnings.push(`The due date ${due} has passed; the deadline is added as overdue.`);
  }
  if (has(val(f, 'fileNumber'))) items.push(profileItem(data, 'company.fileNumber', 'State file number', String(val(f, 'fileNumber'))));
}
function bylawsItems(f, data, items) {
  const mode = val(f, 'boardSizeMode');
  const bylaws = {};
  if (has(mode)) { bylaws.boardSizeMode = mode; for (const k of ['boardSize', 'boardMin', 'boardMax']) if (has(val(f, k))) bylaws[k] = +val(f, k); }
  if (has(val(f, 'fiscalYearEnd'))) items.push(profileItem(data, 'company.fiscalYearEnd', 'Fiscal year end', val(f, 'fiscalYearEnd')));
  if (Object.keys(bylaws).length) {
    const cur = data.company?.bylaws;
    const same = !!cur && JSON.stringify(cur) === JSON.stringify(bylaws);
    const desc = mode === 'fixed' ? `fixed at ${bylaws.boardSize}` : mode === 'range' ? `${bylaws.boardMin} to ${bylaws.boardMax}` : 'set by board resolution';
    items.push(makeItem('profile', 'company.bylaws', { label: 'Board size under the bylaws', detail: `Board size ${desc}`, op: { op: 'set', path: 'company.bylaws', value: bylaws }, from: cur ? JSON.stringify(cur) : '', to: desc, same, conflict: cur && !same ? 'Different bylaws terms are already on record.' : null }));
    const seats = (data.board?.seats || []).length;
    if (mode === 'fixed' && seats && seats !== bylaws.boardSize) items.push(checkItem('seats', 'Board seats differ', `The bylaws fix the board at ${bylaws.boardSize} but ${seats} seats are set up on the Board page.`));
    if (mode === 'range' && seats && (seats < bylaws.boardMin || seats > bylaws.boardMax)) items.push(checkItem('seats', 'Board seats differ', `The Board page has ${seats} seats, outside the bylaws range of ${bylaws.boardMin} to ${bylaws.boardMax}.`));
  }
}
function consentItems(f, data, items, warnings, { filename }) {
  const date = val(f, 'effectiveDate'); const when = dateOk(date) ? date : '';
  const issRows = [], grantRows = [];
  for (let n = 1; n <= 10; n++) {
    const holder = val(f, `issuance${n}_holder`), shares = val(f, `issuance${n}_shares`);
    if (has(holder) && has(shares)) {
      const cname = val(f, `issuance${n}_class`) || 'Common Stock'; const cls = findClass(data, cname);
      const ref = holderRef(data, holder, items);
      if (!cls) { items.push(makeItem('check', `issuance${n}`, { label: `Issuance ${n} cannot be drafted`, detail: `There is no share class "${cname}" in this company. Import the certificate of incorporation first.`, blocked: `No share class "${cname}"`, op: null, checkOnly: true })); continue; }
      issRows.push({ holder, holderKey: ref.key, classId: cls.id, shares: +shares, price: has(val(f, `issuance${n}_price`)) ? +val(f, `issuance${n}_price`) : 0 });
    }
    const gh = val(f, `grant${n}_holder`), gs = val(f, `grant${n}_shares`);
    if (has(gh) && has(gs)) { holderRef(data, gh, items); grantRows.push({ holder: gh, shares: +gs, strike: has(val(f, `grant${n}_strike`)) ? +val(f, `grant${n}_strike`) : 0, optionType: val(f, `grant${n}_type`) || 'ISO' }); }
  }
  const dname = when || 'undated';
  if (issRows.length) {
    const over = [];
    for (const cid of new Set(issRows.map((r) => r.classId))) { const c = data.classes.find((x) => x.id === cid); const want = issRows.filter((r) => r.classId === cid).reduce((a, r) => a + r.shares, 0); const left = c.authorized - issuedOf(data, cid); if (want > left) over.push(`${c.name}: the consent issues ${count(want)} but only ${count(Math.max(0, left))} are authorized and unissued.`); }
    items.push(makeItem('draft', 'shares', { label: 'Draft issuance set (shares)', detail: issRows.map((r) => `${r.holder}: ${count(r.shares)} at ${money(r.price)}`).join('; '), op: { op: 'addDraft', kind: 'shares', name: `Board consent ${dname}`, rows: issRows, when, filename }, conflict: over.length ? over.join(' ') : null }));
  }
  if (grantRows.length) {
    const pool = (data.pools || [])[0];
    items.push(makeItem('draft', 'options', { label: 'Draft grant set (options)', detail: grantRows.map((r) => `${r.holder}: ${count(r.shares)} ${r.optionType} at ${money(r.strike)}`).join('; ') + '. Vesting is not read from a consent: complete it in the draft set.', op: { op: 'addDraft', kind: 'options', name: `Board consent ${dname} grants`, rows: grantRows, when, filename }, blocked: pool || val(f, 'plan_name') ? null : 'There is no equity plan to grant from. Adopt one first.' }));
  }
  const plan = val(f, 'plan_name');
  if (has(plan)) {
    const common = commonClass(data);
    const cur = (data.pools || []).find((p) => norm(p.name) === norm(plan));
    const reserve = val(f, 'plan_reserve');
    const reserved = cur ? deriveState(data, '9999-12-31').pools.find((p) => p.id === cur.id)?.reservedTotal || 0 : 0;
    if (!cur && common) items.push(makeItem('pool', 'plan', { label: `Create plan ${plan}`, detail: 'A new equity plan that issues Common stock', op: { op: 'addPool', name: plan, classId: common.id } }));
    if (!cur && !common) items.push(makeItem('check', 'plan', { label: 'Plan cannot be created', detail: 'The company has no common share class yet.', blocked: 'No common class', op: null, checkOnly: true }));
    if (has(reserve) && when) {
      const delta = +reserve - reserved;
      items.push(makeItem('ledger', 'pool', { label: 'Plan reserve entry', detail: delta ? `Reserves ${count(delta)} shares${reserved ? ` (${count(reserved)} already reserved, total ${count(reserve)})` : ''}` : 'Already reserved', ledger: true, op: { op: 'addLedger', entry: { type: 'pool', date: when, shares: delta, note: `Board consent${filename ? ' (' + filename + ')' : ''}`, planName: plan } }, same: delta === 0, blocked: !common && !cur ? 'No plan to reserve into' : null }));
    } else if (has(reserve)) warnings.push('The reserve was read but the consent has no date, so no reserve entry is proposed.');
  }
  if (val(f, 'valuation409a_adopted')) {
    const fmv = val(f, 'valuation409a_fmv'); const d = val(f, 'valuation409a_date') || when;
    const dup = (data.fmvs || []).some((x) => x.date === d && +x.value === +fmv);
    items.push(makeItem('fmv', 'v409a', { label: 'Record a 409A value', detail: has(fmv) && d ? `${money(fmv)} per share as of ${d}` : 'The value per share or the date was not read', op: { op: 'addFmv', date: d, value: +fmv, source: 'Board consent' }, same: dup, blocked: has(fmv) && dateOk(d) ? null : 'Needs a value per share and a date' }));
  }
  for (let n = 1; n <= 10; n++) {
    const nm = val(f, `officer${n}_name`), title = val(f, `officer${n}_title`);
    if (!has(nm) || !has(title)) continue;
    const cur = (data.company?.signatories || []).find((s) => norm(s.name) === norm(nm));
    const conflict = cur && norm(cur.title) !== norm(title) ? `${nm} is on record as ${cur.title}; the consent appoints them ${title}.` : null;
    items.push(makeItem('signatory', norm(nm), { label: `Officer ${nm}`, detail: title, op: { op: 'addSignatory', name: nm, title }, same: !!cur && !conflict, conflict }));
  }
}
function purchaseItems(f, data, items, warnings, { filename }) {
  const who = val(f, 'purchaser'), shares = val(f, 'shares'), date = val(f, 'date');
  if (!has(who) || !has(shares) || !dateOk(date)) { warnings.push('The purchaser, share count and date are all needed to propose an issuance.'); return; }
  const cname = val(f, 'class') || 'Common Stock';
  const cls = findClass(data, cname) || (/common/i.test(cname) ? commonClass(data) : null);
  const ref = holderRef(data, who, items, { relationship: 'founder' });
  if (!cls) { items.push(makeItem('check', 'issue', { label: 'Issuance cannot be recorded', detail: `There is no share class "${cname}". Import the certificate of incorporation first.`, blocked: `No share class "${cname}"`, op: null, checkOnly: true })); return; }
  const months = has(val(f, 'vestingMonths')) ? +val(f, 'vestingMonths') : 0;
  const entry = { type: 'issue', date, classId: cls.id, shares: +shares, price: has(val(f, 'price')) ? +val(f, 'price') : 0, source: 'purchase', note: `Stock purchase agreement${filename ? ' (' + filename + ')' : ''}`, holderName: who };
  if (months > 0) entry.restricted = { vestStart: dateOk(val(f, 'vestingStart')) ? val(f, 'vestingStart') : date, months, cliffMonths: has(val(f, 'vestingCliff')) ? +val(f, 'vestingCliff') : 0, every: has(val(f, 'vestingEvery')) ? +val(f, 'vestingEvery') : 1 };
  const issued = issuedOf(data, cls.id), left = classesAt(data, deriveState(data)).find((c) => c.id === cls.id).authorized - issued;
  const dup = ref.found && effectiveLedger(data).some((e) => e.type === 'issue' && e.holderId === ref.found.id && +e.shares === +shares && e.date === date);
  const problems = [];
  if (dup) problems.push('An identical issuance (same holder, shares and date) is already in the ledger.');
  if (+shares > left) problems.push(`${cls.name}: this issues ${count(shares)} but only ${count(Math.max(0, left))} are authorized and unissued.`);
  items.push(makeItem('ledger', 'issue', { label: `Issue ${count(shares)} ${cls.name} shares to ${who}`, detail: `${money(entry.price)} per share on ${date}${entry.restricted ? `; restricted stock vesting over ${months} months${entry.restricted.cliffMonths ? `, ${entry.restricted.cliffMonths}-month cliff` : ''} from ${entry.restricted.vestStart}` : '; no vesting terms were read, so the shares are recorded as vested'}`, ledger: true, op: { op: 'addLedger', entry }, conflict: problems.length ? problems.join(' ') : null }));
  if (entry.restricted) warnings.push('Restricted stock needs an 83(b) election mailed within 30 days of the purchase. Import it when it is filed.');
}
function election83bItems(f, data, items, warnings) {
  const who = val(f, 'taxpayer'), shares = val(f, 'shares'), td = val(f, 'transferDate');
  const h = has(who) ? findHolder(data, who) : null;
  const cands = effectiveLedger(data).filter((e) => (e.type === 'issue' || e.type === 'grant') && h && e.holderId === h.id && (!dateOk(td) || e.date === td));
  const restricted = cands.filter((e) => e.restricted || (e.vesting && +e.vesting.months > 0) || (e.type === 'grant' && String(e.awardType || e.optionType).toUpperCase() === 'RSA'));
  const m = restricted.find((e) => +e.shares === +shares) || restricted[0] || cands.find((e) => +e.shares === +shares) || cands[0];
  if (!m) { items.push(makeItem('check', 'election', { label: 'No matching issuance found', detail: has(who) && !h ? `There is no stakeholder named "${who}".` : `No issuance to ${who || 'the taxpayer'}${dateOk(td) ? ' on ' + td : ''} is in the ledger. Record the purchase first (import the stock purchase agreement).`, blocked: 'No matching issuance', op: null, checkOnly: true })); return; }
  const filedOn = val(f, 'signedOn');
  const rec = (data.elections83b || []).find((r) => r.txId === m.id);
  const problems = [];
  if (has(shares) && +shares !== +m.shares) problems.push(`The election covers ${count(shares)} shares but the matching issuance is ${count(m.shares)}.`);
  if (rec?.filedOn && has(filedOn) && rec.filedOn !== filedOn) problems.push(`An election is already recorded as filed on ${rec.filedOn}.`);
  const paid = val(f, 'amountPaid');
  if (has(paid) && m.price != null && Math.abs(+paid - multiplyMoney(m.shares, m.price || 0)) > 0.005) problems.push(`The election says ${money(paid)} was paid; the issuance is ${count(m.shares)} at ${money(m.price || 0)} = ${money(multiplyMoney(m.shares, m.price || 0))}.`);
  items.push(makeItem('election', m.id, { label: `Mark the 83(b) election as filed`, detail: `${h.name}, ${count(m.shares)} shares on ${m.date}${dateOk(filedOn) ? `, signed ${filedOn}` : ''}`, op: { op: 'add83b', txId: m.id, filedOn: dateOk(filedOn) ? filedOn : '' }, same: !!rec?.filedOn && rec.filedOn === filedOn, conflict: problems.length ? problems.join(' ') : null, blocked: dateOk(filedOn) ? null : 'The date the election was signed or mailed is needed (add the "Date signed" value above).' }));
}
function safeItems(f, data, items, warnings, { filename }) {
  const who = val(f, 'investor'), amount = val(f, 'amount'), date = val(f, 'date');
  if (!has(who) || !has(amount) || !dateOk(date)) { warnings.push('The investor, purchase amount and date are all needed to propose a SAFE entry.'); return; }
  const ref = holderRef(data, who, items, { relationship: 'investor', holderType: orgLike.test(who) ? 'entity' : 'individual' });
  const n = (data.ledger || []).filter((t) => t.type === 'safe' && t.kind !== 'note').length + 1;
  const kind = val(f, 'safeKind');
  const entry = { type: 'safe', kind: 'safe', date, amount: +amount, cap: has(val(f, 'cap')) ? +val(f, 'cap') : 0, discount: has(val(f, 'discount')) ? +val(f, 'discount') : 0, rate: 0, maturity: '', label: 'SAFE-' + n, proRata: false, mfn: kind === 'mfn', note: `YC post-money SAFE${filename ? ' (' + filename + ')' : ''}`, holderName: who };
  const dup = ref.found && effectiveLedger(data).some((e) => e.type === 'safe' && e.holderId === ref.found.id && +e.amount === +amount && e.date === date);
  items.push(makeItem('ledger', 'safe', { label: `Record a SAFE from ${who}`, detail: `${money(amount)} on ${date}${entry.cap ? `, ${money(entry.cap)} post-money cap` : ''}${entry.discount ? `, ${Math.round(entry.discount * 10000) / 100}% discount` : ''}${entry.mfn ? ', MFN' : ''}`, ledger: true, op: { op: 'addLedger', entry }, conflict: dup ? 'An identical SAFE (same investor, amount and date) is already in the ledger.' : null }));
}

// A state annual report or statement of information. Its agent and address are those of the state it was filed in: a
// report from another state (a Delaware company's California statement) names the agent there, so its agent is offered
// only as a conflict to confirm, never by default.
function annualReportItems(f, data, items) {
  const name = val(f, 'name');
  if (has(name) && has(data.company?.name) && entityKey(name) !== entityKey(data.company.name)) items.push(checkItem('reportName', 'Entity name differs', `The report is for "${name}" but this company is "${data.company.name}". Check that it is the right company.`));
  const st = val(f, 'state'), home = data.company?.state;
  const otherState = has(st) && has(home) && norm(st) !== norm(home);
  if (has(val(f, 'fileNumber')) && !otherState) items.push(profileItem(data, 'company.fileNumber', 'State file number', String(val(f, 'fileNumber'))));
  if (has(val(f, 'principalAddress'))) items.push(profileItem(data, 'company.address', 'Company address', String(val(f, 'principalAddress'))));
  agentItems(f, data, items);
  const a = items.find((i) => i.id === 'profile:company.agent');
  if (a && otherState) {
    a.conflict = `This report was filed in ${st}, but the company is incorporated in ${home}. The agent it names is the ${st} agent, not the registered agent in ${home}.`;
    a.defaultOn = false;
    const i = items.findIndex((x) => x.id === 'check:agentState'); if (i >= 0) items.splice(i, 1);
  }
  if (otherState && has(val(f, 'fileNumber'))) items.push(checkItem('reportFileNumber', `${st} file number`, `The ${st} file number ${val(f, 'fileNumber')} is not the file number in ${home}, so it is not filled in.`));
}
// A certificate of good standing or status: confirms the name, state, file number and formation date on record.
function goodStandingItems(f, data, items) {
  const name = val(f, 'name');
  if (has(name) && !has(data.company?.name)) items.push(profileItem(data, 'company.name', 'Company name', name));
  else if (has(name) && entityKey(name) !== entityKey(data.company.name)) items.push(checkItem('certName', 'Entity name differs', `The certificate is for "${name}" but this company is "${data.company.name}". Check that it is the right company.`));
  const st = val(f, 'state'), home = data.company?.state;
  if (has(st) && (!has(home) || norm(st) === norm(home))) {
    items.push(profileItem(data, 'company.state', 'State of incorporation', st));
    if (has(val(f, 'fileNumber'))) items.push(profileItem(data, 'company.fileNumber', 'State file number', String(val(f, 'fileNumber'))));
    if (dateOk(val(f, 'incorporatedOn'))) items.push(profileItem(data, 'company.incorporated', 'Date of incorporation', val(f, 'incorporatedOn')));
  } else if (has(st)) items.push(checkItem('certState', `Certificate from ${st}`, `The certificate is from ${st}, but the company is incorporated in ${home}. It may cover a qualification to do business in ${st}; nothing on record is changed.`));
  const status = val(f, 'status');
  if (has(status) && !/^(?:good standing|active|current|in existence)$/i.test(status)) items.push(checkItem('certStatus', 'Not in good standing', `The certificate gives the status "${status}". Check with the state before relying on it.`));
}
// A FAST advisor agreement. The equity is agreed but still needs board approval, so it is proposed as equity in waiting and
// never as an issuance: it reaches the ledger through a draft set once the waiting period is over.
function fastItems(f, data, items, warnings) {
  const who = val(f, 'advisor'), email = String(val(f, 'advisorEmail') || '').trim().toLowerCase(), date = val(f, 'date'), shares = +val(f, 'shares');
  const co = val(f, 'company');
  if (has(co) && has(data.company?.name) && entityKey(co) !== entityKey(data.company.name)) items.push(checkItem('fastCompany', 'Company name differs', `The agreement is with "${co}" but this company is "${data.company.name}". Check that it is the right company.`));
  if (!has(who)) { warnings.push('The advisor is needed to propose any change.'); return; }
  const byEmail = email && (data.stakeholders || []).find((s) => String(s.email || '').trim().toLowerCase() === email);
  const known = findHolder(data, who) || byEmail || null, name = known ? known.name : who;
  if (known && norm(known.name) !== norm(who)) warnings.push(`${who} is on record as ${known.name} (same email address), so that stakeholder is used.`);
  holderRef(data, name, items, { relationship: 'advisor', email });
  const form = String(val(f, 'equityForm') || 'Restricted stock'), options = /option/i.test(form);
  if (!(shares > 0) || !(options || /stock|share/i.test(form))) { warnings.push('No shares or options were read, so no equity in waiting is proposed.'); return; }
  if (!dateOk(date)) { warnings.push('The date both sides had signed is needed before equity in waiting can be proposed. Fill it in above.'); return; }

  const cname = val(f, 'class') || 'Common Stock', cls = findClass(data, cname) || (/common/i.test(cname) ? commonClass(data) : null), pool = (data.pools || [])[0];
  const months = has(val(f, 'vestingMonths')) ? +val(f, 'vestingMonths') : 0, cliffMonths = has(val(f, 'vestingCliff')) ? +val(f, 'vestingCliff') : 0;
  const accel = ['single', 'double'].includes(val(f, 'accelerationType')) ? { acceleration: val(f, 'accelerationType'), accelPct: has(val(f, 'accelerationPct')) ? +val(f, 'accelerationPct') : 100 } : {};
  const note = [has(val(f, 'price')) ? `${money(val(f, 'price'))} per share` : '', accel.acceleration === 'single' ? `${accel.accelPct}% of unvested shares vest on a change of control` : '', has(val(f, 'signingId')) ? `SignWell document ${val(f, 'signingId')}` : ''].filter(Boolean).join('. ');
  const promise = { form: options ? 'options' : 'shares', shares, agreedOn: date, waitMonths: cliffMonths, months, cliffMonths, every: has(val(f, 'vestingEvery')) ? +val(f, 'vestingEvery') : 1, ...(options ? { poolId: pool?.id } : { classId: cls?.id }), ...accel, agreement: 'FAST advisor agreement', note };
  const mine = known ? promisedEquity(data).filter((p) => p.holderId === known.id && p.status !== 'cancelled') : [];
  const same = mine.find((p) => p.form === promise.form && p.shares === shares && p.agreedOn === date), open = mine.find((p) => p !== same && isOpenPromise(p));
  const inLedger = known && effectiveLedger(data).find((e) => (e.type === 'issue' || e.type === 'grant') && e.holderId === known.id && +e.shares === shares);
  const problem = checkPromise({ ...data, stakeholders: [{ id: '_' }] }, { ...promise, holderId: '_' });
  const blocked = same ? null : inLedger ? `${count(shares)} for ${name} are already in the ledger (${inLedger.date}).` : open ? `${name} already has ${count(open.shares)} in Equity in waiting. Change or cancel that entry there if this agreement replaces it.` : problem || null;
  items.push(makeItem('promise', norm(name), { label: `Add ${count(shares)} ${options ? 'options' : `${cls?.name || cname} shares`} for ${name} to Equity in waiting`, same: !!same, blocked,
    detail: `Agreed ${date}${cliffMonths ? `, ${cliffMonths}-month wait` : ''}; ${months ? `vests over ${months} months${cliffMonths ? ` with a ${cliffMonths}-month cliff` : ''}` : 'no vesting'}${accel.acceleration === 'single' ? '; vests on a change of control' : ''}. Not on the cap table until it is issued.`, op: { op: 'addPromise', holderName: name, promise } }));
  if (val(f, 'includesPurchaseAgreement')) {
    const by = new Date(Date.parse(date) + 30 * 86400000).toISOString().slice(0, 10);
    items.push(makeItem('check', 'fastPurchase', { label: 'It includes a signed stock purchase agreement', op: null, defaultOn: false, checkOnly: true, detail: `This import issues no stock: the shares wait until you issue them. But the purchase agreement in the same file is already signed and says the company sells the shares, effective ${date}. If they legally passed on that date, the 83(b) election was due by ${by}, whatever date is recorded here. Settle this with your counsel before you issue.` }));
  }
}
const MAPPERS = {
  ein_notice: einItems, ein_verification: einItems, agent_designation: agentItems,
  annual_report: annualReportItems, good_standing: goodStandingItems,
  charter: (f, d, i, w, o) => { charterItems(f, d, i, 'charter'); agentItems(f, d, i); }, charter_amendment: (f, d, i, w, o) => { charterItems(f, d, i, 'charter_amendment'); agentItems(f, d, i); },
  franchise_tax: franchiseItems, bylaws: bylawsItems, written_consent: consentItems, stock_purchase: purchaseItems, election_83b: election83bItems, safe: safeItems, fast_agreement: fastItems,
};

// -> { items, warnings }. Does not touch `data`.
export function proposeChanges(type, fields, data, { filename = '' } = {}) {
  const items = [], warnings = [];
  const map = MAPPERS[type];
  if (map && data) map(fields || {}, data, items, warnings, { filename });
  if (!map) warnings.push('Nothing is proposed for an unrecognised document. It is kept with its text.');
  else if (!items.length) warnings.push('No changes could be proposed from these fields.');
  // stakeholders come first so rows can refer to them
  const order = { stakeholder: 0, class: 1, pool: 2, director: 2.5, profile: 3, draft: 4, promise: 4.5, ledger: 5, election: 6, task: 7, fmv: 8, signatory: 9, check: 10 };
  items.sort((a, b) => (order[a.kind] ?? 9) - (order[b.kind] ?? 9));
  return { type, items, warnings, conflicts: items.filter((i) => i.conflict).map((i) => ({ id: i.id, label: i.label, message: i.conflict })) };
}
export const defaultSelection = (proposal) => proposal.items.filter((i) => i.defaultOn && !i.same && !i.blocked && !i.checkOnly).map((i) => i.id);

// ---------------------------------------------------------------------------------------------- apply
const setPath = (obj, path, value) => { const ks = path.split('.'); let o = obj; for (const k of ks.slice(0, -1)) o = o[k] || (o[k] = {}); o[ks[ks.length - 1]] = value; };

export class NotConfirmedError extends Error { constructor() { super('Nothing was applied: the change has not been confirmed.'); this.name = 'NotConfirmedError'; } }

// Applies the selected items to `data` (mutates it). Returns { applied: [{id, kind, label, detail}], ledgerEntryIds, draftIds }.
// Without { confirmed: true } it throws before changing anything.
export function applyChanges(data, proposal, { selected = [], confirmed = false, by = '', filename = '', docId = '', source = '', resolutions = [], now = new Date().toISOString() } = {}) {
  if (confirmed !== true) throw new NotConfirmedError();
  const pick = new Set(selected);
  const chosen = proposal.items.filter((i) => pick.has(i.id));
  const bad = chosen.find((i) => i.blocked || i.checkOnly || !i.op);
  if (bad) throw new Error(`"${bad.label}" cannot be applied: ${bad.blocked || 'it is informational only'}.`);
  // every holder a chosen row refers to must exist already or be added by a chosen stakeholder item
  const willExist = new Set(chosen.filter((i) => i.kind === 'stakeholder').map((i) => norm(i.op.name)));
  for (const i of chosen) {
    const names = i.kind === 'draft' ? i.op.rows.map((r) => r.holder) : i.kind === 'ledger' && i.op.entry.holderName ? [i.op.entry.holderName] : i.kind === 'director' ? [i.op.name] : i.kind === 'promise' ? [i.op.holderName] : [];
    for (const n of names) if (!findHolder(data, n) && !willExist.has(norm(n))) throw new Error(`"${i.label}" needs the stakeholder ${n}: select "Add stakeholder ${n}" too.`);
  }
  // a plan reserve needs a plan: an existing one or a chosen item that creates it
  for (const i of chosen) if (i.kind === 'ledger' && i.op.entry?.planName && !(data.pools || []).length && !chosen.some((x) => x.kind === 'pool')) throw new Error(`"${i.label}" needs an equity plan: select the item that creates the plan too.`);
  // a ledger entry for a class that is not in the company must come with the chosen item that creates it
  const newClasses = new Set(chosen.filter((i) => i.kind === 'class' && i.op.op === 'addClass').map((i) => i.op.cls.id));
  for (const i of chosen) { const cid = i.kind === 'ledger' && i.op.entry?.classId; if (cid && !(data.classes || []).some((c) => c.id === cid) && !newClasses.has(cid)) throw new Error(`"${i.label}" needs its share class: select the item that creates the class too.`); }
  const applied = [], ledgerEntryIds = [], draftIds = [], txByItem = {};
  normalizeData(data);
  const holderIds = new Map(); // normalized name -> id
  const holderId = (name) => holderIds.get(norm(name)) || findHolder(data, name)?.id;
  const poolFor = (name) => (data.pools || []).find((p) => norm(p.name) === norm(name)) || (data.pools || [])[0];
  const done = (i) => applied.push({ id: i.id, kind: i.kind, label: i.label, detail: i.sensitive ? 'updated' : i.detail || '' });
  const byKind = (k) => chosen.filter((i) => i.kind === k);
  for (const i of byKind('stakeholder')) {
    const o = i.op;
    const s = { id: uid('sh'), name: o.name, relationship: o.relationship || '', type: o.holderType || 'individual', email: o.email || '', title: '' };
    data.stakeholders.push(s); holderIds.set(norm(o.name), s.id); done(i);
  }
  for (const i of byKind('class')) {
    const o = i.op;
    if (o.op === 'addClass') data.classes.push(o.cls); else { const c = data.classes.find((x) => x.id === o.id); if (c) { c.authorized = o.authorized; if (o.par != null) c.par = o.par; } }
    done(i);
  }
  for (const i of byKind('pool')) { data.pools.push({ id: uid('pool'), name: i.op.name, classId: i.op.classId }); done(i); }
  for (const i of byKind('profile')) { setPath(data, i.op.path, i.op.value); done(i); }
  for (const i of byKind('director')) {
    const id = holderId(i.op.name); const board = data.board || (data.board = { seats: [] });
    if (!(board.seats || (board.seats = [])).some((s) => s.directorId === id)) board.seats.push({ id: uid('seat'), label: 'Director', electedBy: 'common', directorId: id, since: i.op.since || '' });
    done(i);
  }
  for (const i of byKind('draft')) {
    const o = i.op; const stamp = now;
    const rows = o.rows.map((r) => o.kind === 'shares'
      ? { holderId: holderId(r.holder), classId: r.classId, shares: r.shares, price: r.price }
      : { holderId: holderId(r.holder), poolId: poolFor('')?.id, shares: r.shares, strike: r.strike, optionType: r.optionType, vestStart: o.when || '', months: 0, cliffMonths: 0, every: 1 });
    const set = { id: uid('draft'), name: o.name, kind: o.kind, status: 'draft', rows, created: stamp, updated: stamp, source: `Imported from ${o.filename || filename || 'a document'}` };
    (data.drafts || (data.drafts = [])).push(set); draftIds.push(set.id); done(i);
  }
  for (const i of byKind('promise')) {
    const p = { ...i.op.promise, holderId: holderId(i.op.holderName) }, problem = checkPromise(data, p);
    if (problem) throw new Error(`"${i.label}": ${problem}`);
    (data.promised || (data.promised = [])).push({ id: uid('prm'), created: now, by, ...p, ...(docId ? { importedFrom: docId } : {}) }); done(i);
  }
  for (const i of byKind('ledger')) {
    const e = { ...i.op.entry };
    if (e.holderName) { e.holderId = holderId(e.holderName); delete e.holderName; }
    if (e.planName) { const p = poolFor(e.planName); e.poolId = p?.id; delete e.planName; }
    const tx = { id: uid('tx'), recorded: now, by, ...e, ...(docId ? { importedFrom: docId } : {}) };
    data.ledger.push(tx); ledgerEntryIds.push(tx.id); txByItem[i.id] = tx.id; done(i);
  }
  for (const i of byKind('election')) {
    const o = i.op; const recs = data.elections83b;
    const rec = recs.find((r) => r.txId === o.txId);
    if (rec) Object.assign(rec, { filedOn: o.filedOn, proofSaved: true, notNeeded: false }); else recs.push({ id: uid('e83'), txId: o.txId, filedOn: o.filedOn, tracking: '', proofSaved: true, notNeeded: false });
    done(i);
  }
  for (const i of byKind('task')) { (data.tasks || (data.tasks = [])).push({ id: uid('task'), title: i.op.title, date: i.op.date, done: false }); done(i); }
  for (const i of byKind('fmv')) { (data.fmvs || (data.fmvs = [])).push({ id: uid('fmv'), date: i.op.date, value: i.op.value, source: i.op.source }); done(i); }
  for (const i of byKind('signatory')) {
    const list = data.company.signatories || (data.company.signatories = []);
    const cur = list.find((s) => norm(s.name) === norm(i.op.name));
    if (cur) cur.title = i.op.title; else list.push({ name: i.op.name, title: i.op.title, email: i.op.email || '', signs: [] });
    done(i);
  }
  if (applied.length) (data.imports || (data.imports = [])).push({ id: uid('imp'), at: now, by, format: 'document', files: [filename], mapped: applied.length, skipped: proposal.items.length - applied.length, mismatches: chosen.filter((i) => i.conflict).length });
  if (applied.length) recordDecision(data, { actor: by, action: 'accepted', source: source || 'scan', at: now, summary: `Applied ${applied.length} change${applied.length === 1 ? '' : 's'} from ${filename || 'a document'}: ${applied.slice(0, 3).map((a) => a.label).join('; ')}${applied.length > 3 ? '…' : ''}`, ledgerIds: ledgerEntryIds, docIds: [docId] });
  // Each settled conflict is a decision of its own: which source won, with the values and the evidence that were on screen.
  // Choosing the current value changes nothing, so it is recorded here and not in `applied`.
  for (const r of resolutions) {
    const rec = resolutionRecord(r), c = r.conflict;
    recordDecision(data, { actor: by, action: 'resolved', source: source || 'scan', at: now, resolution: rec, ledgerIds: txByItem[c.itemId] ? [txByItem[c.itemId]] : [], docIds: [docId],
      summary: `${c.field}: ${rec.kept ? 'kept' : 'used'} ${rec.chosenLabel}${rec.explicit ? '' : ' (not decided, current value kept)'}` });
  }
  return { applied, ledgerEntryIds, draftIds };
}
