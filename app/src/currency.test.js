// @ts-check
// node src/currency.test.js : a transaction agreed in another currency keeps what was agreed and the rate, the
// recorded figure must follow from them, and the reporting currency stays put afterwards. A company in US dollars is
// written as before.
import { checkSave } from './ledgerCheck.js';
import { converted, fxProblem, rateOn, setDisplayCurrency } from './currency.js';
import { sharePrice } from './fmt.js';
import { toOCF } from './ocf.js';
import { company, tx, asserter } from './testCompany.js';

const check = asserter();

check(converted('issue', 1.5, 1.08) === 1.62, 'a price converts to six places');
check(converted('safe', 100000, 1.085437) === 108543.7, 'an amount converts to the cent');

const base = company({
  stakeholders: [{ id: 'ada', name: 'Ada Example' }],
  classes: [{ id: 'common', name: 'Common', kind: 'common', authorized: 10000, issuePrice: 0.1 }],
  ledger: [],
});
const fx = { currency: 'EUR', original: 1.5, rate: 1.08, rateDate: '2024-01-01' };
const issue = tx('i1', 'issue', '2024-01-02', { holderId: 'ada', classId: 'common', shares: 10, price: 1.62, fx });
const add = (/** @type {object[]} */ entries, data = base) => ({ ...data, ledger: [...data.ledger, ...entries] });
const codes = (/** @type {any} */ previous, /** @type {any} */ next) => checkSave(previous, next).map((p) => p.code);

check(codes(base, add([issue])).length === 0, 'a converted purchase saves: ' + codes(base, add([issue])));
check(codes(base, add([{ ...issue, price: 1.5 }])).includes('bad_value'), 'the price must follow from the rate');
check(codes(base, add([{ ...issue, fx: { ...fx, rate: -1 } }])).includes('bad_value'), 'a rate is above zero');
check(codes(base, add([{ ...issue, fx: { ...fx, currency: 'USD', rate: 1.08 } }])).includes('bad_value'),
  'the reporting currency needs no rate');
check(!!fxProblem({ type: 'grant', fx }), 'only purchases, buybacks and SAFEs keep a currency');

const saved = add([issue]);
const relabelled = { ...saved, company: { ...saved.company, currency: 'GBP' } };
check(codes(saved, relabelled).includes('currency_locked'), 'the reporting currency is then fixed');
check(codes(base, { ...base, company: { ...base.company, currency: 'GBP' } }).length === 0, 'until then it may change');

// a correction cannot leave the two figures disagreeing
const fix = tx('c1', 'correction', '2024-02-01', {
  targetId: 'i1', action: 'replace', reason: 'typo', entry: { ...issue, price: 2 },
});
check(codes(saved, add([fix], saved)).includes('bad_value'), 'a correction is checked too');

const euro = (/** @type {string} */ date, /** @type {number} */ rate) => ({ currency: 'EUR', date, rate });
const list = { fxRates: [euro('2024-01-01', 1), euro('2024-03-01', 2)] };
check(rateOn(list, 'EUR', '2024-02-01')?.rate === 1, 'the latest rate on or before the day');

check(sharePrice(2) === '$2.00', 'dollars by default');
setDisplayCurrency('EUR');
check(sharePrice(2) === '€2.00', 'the reporting currency is shown');
setDisplayCurrency(undefined);
const ocf = JSON.stringify(toOCF(/** @type {any} */ ({ ...saved, company: { ...saved.company, currency: 'GBP' } })));
check(ocf.includes('"GBP"') && !ocf.includes('"USD"'), 'the export names the reporting currency');
console.log('Currency: all checks passed');
