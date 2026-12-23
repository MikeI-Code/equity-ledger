// @ts-check
// How the ledger replays a tender offer buyback. An ordinary buyback takes back only shares that have not vested; a
// tender offer (an entry with `tenderId`) buys shares that are the holder's own, so it needs a certificate with
// nothing left unvested. It imports nothing from model.js, which imports it.

/** @typedef {Record<string, any>} Row */

/**
 * @param {Row} entry the repurchase entry
 * @param {object} c
 * @param {Row | undefined} c.cert the outstanding certificate it names
 * @param {number} c.unvested shares of it not vested on the entry's date
 * @param {Row[]} c.certs where the certificate for what is left goes
 * @param {Row[]} c.repurchases
 * @param {(remainder: number) => {restricted?: Row, label: string}} c.remainder
 * @returns {number} shares that could not be bought: 0 when it took effect
 */
export function replayTenderBuyback(entry, { cert, unvested, certs, repurchases, remainder }) {
  if (!cert || unvested > 0 || entry.shares > cert.shares) return entry.shares || 1;
  const price = entry.price != null ? Number(entry.price) : cert.price;
  cert.status = 'repurchased';
  repurchases.push({
    id: entry.id, certId: cert.id, certLabel: cert.label, holderId: cert.holderId, classId: cert.classId,
    shares: entry.shares, price, amount: entry.shares * price, date: entry.date, reason: entry.reason || '',
  });
  const left = cert.shares - entry.shares;
  if (left > 0) {
    certs.push({
      ...cert, id: entry.id + '_r', shares: left, status: 'outstanding', heldSince: cert.heldSince || cert.date,
      source: 'balance of ' + cert.label + ' after tender offer', ...remainder(left),
    });
  }
  return 0;
}
