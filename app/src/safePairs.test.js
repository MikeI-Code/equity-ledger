// @ts-check
// node src/safePairs.test.js : a SAFE conversion and the shares it issued go together.
import { previewEntries } from './ledgerCheck.js';
import { conversionPartners } from './safePairs.js';
import { asserter, company, tx } from './testCompany.js';

const assert = asserter();
const round = (/** @type {object} */ link) => company({ ledger: [
  tx('s', 'safe', '2024-01-01', { holderId: 'ada', amount: 100, label: 'SAFE-1' }),
  tx('i', 'issue', '2024-06-01', {
    holderId: 'ada', classId: 'seed', shares: 500, price: 1, source: 'SAFE conversion', ...link,
  }),
  tx('c', 'safe_convert', '2024-06-01', { safeId: 's', shares: 500 }),
] });
const fix = (/** @type {string} */ id, /** @type {string} */ targetId, /** @type {object | null} */ entry = null) => (
  tx(id, 'correction', '2025-01-01', {
    targetId, reason: 'x', ...(entry ? { action: 'replace', entry } : { action: 'void' }),
  })
);
for (const [name, data] of [['linked', round({ safeId: 's' })], ['older', round({})]]) {
  const codes = (/** @type {import('./types.js').RawEntry[]} */ ...entries) => (
    previewEntries(data, entries).map((p) => p.code).join()
  );
  assert(codes(fix('v', 'c')) === 'half_conversion', `${name}: the conversion cannot be voided alone`);
  assert(codes(fix('v', 'i')) === 'half_conversion', `${name}: its shares cannot be voided alone`);
  assert(codes(fix('v', 'i', { ...data.ledger[1], shares: 400 })) === 'half_conversion',
    `${name}: one side cannot be changed alone`);
  assert(!codes(fix('v', 'i'), fix('w', 'c')), `${name}: both can be voided together`);
  assert(!codes(fix('v', 'i', { ...data.ledger[1], price: 2 })), `${name}: the price can be corrected`);
  assert(conversionPartners(data, 'c').join() === 'i,c' && conversionPartners(data, 'i').join() === 'i,c',
    `${name}: each entry knows its partner`);
  const gone = { ...data, ledger: [...data.ledger, fix('v', 'i'), fix('w', 'c')] };
  assert(previewEntries(gone, [fix('x', 'v')]).map((p) => p.code).join() === 'half_conversion',
    `${name}: one side cannot be brought back alone`);
}
assert(conversionPartners(round({}), 's').join() === 's', 'other entries have no partner');
