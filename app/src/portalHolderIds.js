// @ts-check
// Portal accounts of records that were merged away. Their pages still have to be published, or they would go on
// showing what was true before the merge.
import { keptHolder, sameHolder } from './corrections.js';

/** @typedef {Record<string, any>} Row */

/** Records merged away while invited to the portal, and not since removed from it. */
function invitedAliases(/** @type {Row} */ data) {
  // an undone merge brings its record back to the stakeholders, so it is no longer an alias
  return /** @type {Row[]} */ (data.ledger || [])
    .filter((e) => e.type === 'holder_merge' && e.removed?.portalInvited && keptHolder(data, e.fromId) !== e.fromId)
    .map((e) => e.fromId)
    .filter((id) => {
      const kept = data.stakeholders.find((/** @type {Row} */ s) => s.id === keptHolder(data, id));
      return !!kept && !kept.revokedAliases?.includes(id);
    });
}

/**
 * The accounts to publish: those asked for, or all invited, with every account of the same person.
 * @param {Row} data
 * @param {string[]} [holderIds]
 * @returns {string[]}
 */
export function publishIds(data, holderIds) {
  const aliases = invitedAliases(data);
  const asked = holderIds || [
    ...data.stakeholders.filter((/** @type {Row} */ s) => s.email && s.portalInvited)
      .map((/** @type {Row} */ s) => s.id),
    ...aliases,
  ];
  const also = holderIds
    ? asked.flatMap((id) => aliases.filter((alias) => keptHolder(data, alias) === keptHolder(data, id))) : [];
  return [...new Set([...asked, ...also])];
}

/**
 * @param {Row} data
 * @param {string} holderId
 * @returns {boolean} whether this person has a portal page to keep up to date, under any of their records
 */
export function isInvited(data, holderId) {
  const ids = sameHolder(data, holderId);
  return data.stakeholders.some((/** @type {Row} */ s) => ids.has(s.id) && s.portalInvited)
    || invitedAliases(data).some((id) => ids.has(id));
}
