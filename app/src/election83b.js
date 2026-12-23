// Fills the 83(b) election template (templates.js, id 'election83b') from an issuance in the ledger, for the Prepare 83(b)
// button on the tracker. Nothing is guessed: a figure the records do not hold is left empty, and `notes` says what to check.
import { deriveState, elections83b, fmvAt, restrictedVested } from './model.js';
import { isOpen } from './signhelp.js';
import { effectiveLedger } from './corrections.js';

const num = (x) => Math.round(+x || 0).toLocaleString('en-US');
const BLANK = '_'.repeat(44); // room to write by hand

// Vesting in words, as the election's "restrictions" line. `r` is a certificate's `restricted` block.
export function restrictionText(r) {
  if (!r?.months) return '';
  const every = +r.every || 1, step = every === 1 ? 'monthly' : every === 3 ? 'quarterly' : every === 12 ? 'yearly' : `every ${every} months`;
  return `the shares vest ${step} over ${r.months} months from ${r.vestStart}${r.cliffMonths ? `, with nothing vesting in the first ${r.cliffMonths} months` : ''}, and the company may buy back unvested shares at the original price if service ends`;
}

// The saved election for an issuance: the newest one made with the button.
export const electionDoc = (data, txId) => (data.documents || []).filter(d => d.templateId === 'election83b' && d.values?.txId === txId).pop() || null;

// { values, notes } for one issuance, or null when it is not one that can still be filed on time.
export function prepareElection(data, txId, asOf) {
  const st = deriveState(data, asOf), row = elections83b(data, st, asOf).find(r => r.txId === txId);
  const t = effectiveLedger(data).find(x => x.id === txId), cert = st.certs.find(c => c.id === txId);
  if (!row || row.status !== 'due' || !t || !cert) return null;
  const holder = data.stakeholders.find(s => s.id === cert.holderId), notes = [];
  // an early exercise entry carries no price: the price and count are those of the day it was made
  const bought = t.type === 'exercise' ? st.exercises.find(x => x.id === txId) : null;
  const paid = t.type === 'grant' ? t.strike : bought ? bought.strike : t.price, hasPaid = paid != null && paid !== '' && Number.isFinite(+paid);
  const common = data.classes.find(c => c.id === cert.classId)?.kind === 'common';
  const f = common ? fmvAt(data, t.date) : null, fmv = f?.valid && +f.value > 0 ? +f.value : '';
  const restrictions = restrictionText(cert.restricted), vested = cert.restricted ? restrictedVested({ ...cert, shares: t.shares }, t.date) : t.shares;

  notes.push(`Transfer date: this uses the issue date in the ledger, ${t.date}. If the signed agreement transferred the shares earlier, the 30 days started then.`);
  if (fmv === '') notes.push(common ? `Fair market value: no 409A value was in force on ${t.date}. Enter the value on that day.` : 'Fair market value: the recorded values are for common stock. Enter the value of this class on the transfer date.');
  else notes.push(`Fair market value: from the value recorded on ${f.date}.`);
  if (!hasPaid) notes.push('Amount paid: the ledger has no price for these shares. Enter what was paid.');
  else if (fmv !== '' && +paid < fmv) notes.push('The price paid is below the fair market value, so the election makes the difference taxable income for the year of the transfer.');
  if (!restrictions) notes.push('Restrictions: the ledger has no vesting terms for these shares. Describe the restrictions from the signed agreement.');
  else if (vested >= t.shares) notes.push('All of these shares had vested by the transfer date, so an election may not be needed. Ask a tax adviser.');
  else if (vested > 0) notes.push(`${num(vested)} of the ${num(t.shares)} shares had already vested by the transfer date. An election is for unvested shares, so ask a tax adviser how to list them.`);
  if (restrictions) notes.push('Restrictions: compare the vesting and buy-back wording with the signed agreement.');
  if (!holder?.address) notes.push('Address: none on file for this person. Type it here, or they can write it in by hand.');
  if (holder?.type && holder.type !== 'individual') notes.push('The holder is not an individual. The election is made by the person who performs the services, so ask a tax adviser.');
  notes.push('Taxpayer ID: leave it blank. They write it on the printed copy, so it is never stored here.');

  return { notes, values: { txId, party: cert.holderId, address: holder?.address || BLANK, tin: '_____-____-_______', shares: t.shares, cls: cert.classId, date: t.date, year: t.date.slice(0, 4), restrictions, fmv, price: hasPaid ? +paid : '', irs: BLANK } };
}

// What can be done with a saved election, given its newest envelope: no edits while the holder is signing the sent copy; send
// again once that one was declined, voided or expired, or when the form was changed after it was signed.
export function electionSteps(doc, env) {
  if (isOpen(env)) return { send: false, edit: false };
  const signed = env?.status === 'completed', changed = signed && Date.parse(doc.updated || 0) > (env.completedAt || env.updatedAt || 0);
  return { send: !signed || changed, edit: true, changed };
}

// What a saved election says differently from the ledger now (an entry corrected later, or a value changed by hand).
export function electionDiffers(data, doc, asOf) {
  const now = prepareElection(data, doc?.values?.txId, asOf)?.values; if (!now) return [];
  return [['party', 'holder'], ['shares', 'shares'], ['cls', 'class'], ['date', 'transfer date'], ['price', 'price paid'], ['restrictions', 'vesting terms']]
    .filter(([k]) => now[k] !== '' && String(now[k]) !== String(doc.values[k])).map(([, label]) => label);
}
