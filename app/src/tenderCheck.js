// @ts-check
// A buyback or transfer that says it settles a tender offer is exempt from the rule that only unvested shares are
// bought back, so a new one must really fit a recorded offer: not cancelled, past its last day, the same class,
// price and buyer. Imports no replay: the caller gives the class of each certificate.

/** @typedef {Record<string, any>} Row */

/** What is wrong with one settling entry, or ''. */
function misfit(/** @type {Row} */ entry, /** @type {Row | undefined} */ offer,
  /** @type {string | undefined} */ classId) {
  if (!offer) return 'names a tender offer that is not recorded.';
  if (offer.cancelled) return 'settles a cancelled tender offer.';
  if (!(entry.date > offer.closesOn)) return 'is dated before its tender offer closed.';
  if (classId !== offer.classId) return 'is not of the share class the tender offer is for.';
  const company = offer.buyer === 'company';
  const price = company ? entry.price : entry.pricePerShare;
  const buyerOk = company ? entry.type === 'repurchase'
    : entry.type === 'transfer' && entry.toHolderId === offer.buyer;
  return buyerOk && Math.abs(price - offer.price) < 5e-7 ? '' : 'does not match the buyer or price of the offer.';
}

/**
 * @param {Row} previous the saved company
 * @param {Row} next the company to be saved
 * @param {Map<string, string>} classOf certificate id to class id, from the replayed company
 * @returns {{code: string, message: string, entryId: string}[]}
 */
export function tenderProblems(previous, next, classOf) {
  const added = (next.ledger || []).slice(previous.ledger?.length || 0);
  return added.flatMap((/** @type {Row} */ saved) => {
    const entry = saved.type === 'correction' ? saved.entry : saved;
    if (!entry?.tenderId) return [];
    const offer = (next.tenderOffers || []).find((/** @type {Row} */ o) => o.id === entry.tenderId);
    const why = misfit(entry, offer, classOf.get(entry.certId));
    return why ? [{ code: 'bad_tender', message: `A tender offer entry ${why}`, entryId: saved.id }] : [];
  });
}
