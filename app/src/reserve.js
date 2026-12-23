// @ts-check
// How much of a class's authorized shares the equity plans still hold back.

/** @typedef {import('./types.js').DerivedState} State */

/**
 * The part of the plan reserves of a class that has not yet become shares. Certificates issued from a plan (direct
 * issues, restricted stock, exercises and settlements) are already counted as issued, so counting their reserve again
 * would ask for those authorized shares twice.
 * @param {State} state
 * @param {string} classId
 * @returns {number}
 */
export function unusedReserve(state, classId) {
  const poolOfCert = new Map(state.allCerts.map((c) => [c.id, c.poolId]));
  return state.pools.filter((p) => p.classId === classId).reduce((total, pool) => {
    const awards = state.grants.filter((g) => g.poolId === pool.id);
    // the plan's grants include direct issues and restricted stock, which are not tracked as awards
    const direct = pool.granted - awards.reduce((sum, g) => sum + g.shares, 0);
    const fromAwards = awards.reduce((sum, g) => sum + (
      g.awardType === 'SAR' ? g.sharesIssued : g.exercised - (g.withheldReturned || 0)
    ), 0);
    const boughtBack = state.repurchases.filter((r) => poolOfCert.get(r.certId) === pool.id)
      .reduce((sum, r) => sum + (r.sharesNow ?? r.shares), 0);
    return total + Math.max(0, pool.reservedTotal - direct - fromAwards + boughtBack);
  }, 0);
}
