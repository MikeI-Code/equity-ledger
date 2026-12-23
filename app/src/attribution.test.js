// @ts-check
// node src/attribution.test.js : who and when on new entries is what the server can vouch for.
import { attributionProblems } from './attribution.js';
import { asserter, company, tx, withEntries } from './testCompany.js';

const assert = asserter();
const now = Date.parse('2026-01-10T12:00:00Z');
const stored = company({ ledger: [tx('a', 'pool', '2024-01-01', { poolId: 'plan', shares: 1 })] });
const codes = (/** @type {object} */ rest, from = stored) => attributionProblems(from, withEntries(from, [
  { ...tx('n', 'pool', '2025-01-01', { poolId: 'plan', shares: 1 }), recorded: '2026-01-10T11:00:00Z', ...rest },
]), 'Ada@Example.test', now).map((p) => p.code).join();
assert(!codes({}), 'my own entry, just recorded');
assert(!codes({ recorded: '2026-01-05T00:00:00Z' }), 'an entry that waited offline for some days');
assert(codes({ by: 'bo@example.test' }) === 'wrong_author', 'not in another name');
assert(codes({ by: undefined }) === 'wrong_author', 'not without a name');
assert(codes({ recorded: '2020-01-01T00:00:00Z' }) === 'wrong_time', 'not backdated');
assert(codes({ recorded: '2026-01-12T00:00:00Z' }) === 'wrong_time', 'not in the future');
assert(codes({ recorded: undefined }) === 'wrong_time', 'not without a time');
assert(!codes({ by: 'bo@example.test', recorded: '2020-01-01T00:00:00Z' }, company()),
  'the first entries of an empty company may be an import with its own history');
