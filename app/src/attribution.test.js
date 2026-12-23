// @ts-check
// node src/attribution.test.js : who and when on new entries is what the server can vouch for.
import { attributionProblems, signed } from './attribution.js';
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
assert(codes({ by: 'bo@example.test' }, company()) === 'wrong_author', 'the first entry is checked like any other');
const unsigned = { ledger: [{ id: 'x' }, { id: 'y', by: 'bo@example.test', recorded: '2020-01-01T00:00:00Z' }] };
const [mine, theirs] = /** @type {any} */ (signed(unsigned, 'ada@example.test', '2026-01-01T00:00:00Z')).ledger;
assert(mine.by === 'ada@example.test' && mine.recorded === '2026-01-01T00:00:00Z',
  'entries made by the app get the name of the person');
assert(theirs.by === 'bo@example.test' && theirs.recorded === '2020-01-01T00:00:00Z', 'and keep one they have');
