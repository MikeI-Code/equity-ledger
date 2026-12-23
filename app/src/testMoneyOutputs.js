// @ts-check
// Collects the money figures of one company from everywhere they are worked out. Test support only.
import {
  capOverview,
  capTable,
  deriveState,
  equityStatement,
  fundingRounds,
  modelRound,
  packetStatus,
  proRataRights,
  rule701,
  runScenario,
  safeTermsMix,
  sbcExpense,
  securityRows,
} from './model.js';
import { REPORTS, runReport } from './reports.js';
import { SOURCES, runCustom } from './reportBuilder.js';
import { holderSnapshot } from './portal.js';

const AS_OF = '2026-12-23';
const MONEY_KEY = /^(amount|cash|paid|spread|cost|costToExercise|payout|value|total|fairValue|recognised)$/i;
const MONEY_WORD = /cash|amount|paid|sold|spread|cost|payout|value|total|recognised|price|^(pre|post)Money$/i;

/**
 * Every number under a key that names money, as `path: value`.
 * @param {unknown} node
 * @param {string} [path]
 * @param {Record<string, number>} [out]
 * @returns {Record<string, number>}
 */
function figures(node, path = '', out = {}) {
  if (Array.isArray(node)) {
    node.forEach((item, index) => figures(item, `${path}[${index}]`, out));
    return out;
  }
  if (!node || typeof node !== 'object') return out;
  for (const [key, value] of Object.entries(node)) {
    const next = path ? `${path}.${key}` : key;
    if (typeof value !== 'number') figures(value, next, out);
    else if (MONEY_KEY.test(key) || MONEY_WORD.test(key)) out[next] = value;
  }
  return out;
}

/**
 * @param {import('./types.js').CompanyData} data
 * @returns {Promise<Record<string, number>>} every money figure by where it comes from
 */
export async function moneyOutputs(data) {
  const state = deriveState(data, AS_OF);
  const round = modelRound(data, state, { preMoney: 9000000, investment: 1000000, targetPoolPct: 0.1 });
  const holders = data.stakeholders.map((holder) => holder.id);
  return figures({
    capTable: capTable(data, state).rows,
    overview: capOverview(data, state),
    rounds: fundingRounds(data),
    repurchases: state.repurchases,
    payouts: state.payouts,
    sars: state.grants.map((grant) => ({ cashPaid: grant.cashPaid })),
    securities: securityRows(data, state),
    rule701: rule701(data, state),
    safeMix: safeTermsMix(data),
    expense: sbcExpense(data, state),
    round: { safes: round.safes.map((safe) => ({ amount: safe.amount })) },
    proRata: proRataRights(data, state, round),
    statements: holders.map((id) => equityStatement(data, state, id, { exitValues: [1000000.01] })),
    scenarios: (data.scenarios || []).map((scenario) => runScenario(data, scenario)),
    sale: runScenario(data, { id: 's', type: 'waterfall', name: 's', date: AS_OF, exitValue: 1000000.01 }),
    packets: (data.packets || []).map((packet) => ({ cost: packetStatus(packet, AS_OF).purchasePrice })),
    reports: REPORTS.map((report) => runReport(data, report, { asOf: AS_OF }).rows),
    builder: SOURCES.map((source) => {
      const columns = source.fields.map((/** @type {{ key: string }} */ field) => field.key);
      return runCustom(data, { source: source.id, columns, asOf: AS_OF, filters: [] }).rows;
    }),
    portal: holders.map((id) => holderSnapshot(data, id, AS_OF)),
  });
}
