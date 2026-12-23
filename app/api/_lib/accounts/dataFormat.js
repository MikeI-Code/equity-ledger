// @ts-check
// The format of a company's stored data. A release that changes what the ledger can hold raises DATA_FORMAT; an older
// server then refuses the data instead of reading it wrongly and saving over it. It cannot protect against releases
// from before the mark existed: rolling back to one of those means restoring a backup (ACCOUNTS.md).

/** 2: corrections, splits, offers and the other entry types added after the first release. */
export const DATA_FORMAT = 2;

/** The entry types of the releases from before the mark. A ledger with only these is stored as it always was. */
const FIRST_TYPES = new Set(['issue', 'transfer', 'cancel_cert', 'repurchase', 'pool', 'grant', 'exercise', 'settle',
  'forfeit', 'terminate', 'change_of_control', 'safe', 'safe_amend', 'safe_convert', 'vesting_amend']);

/**
 * @template T
 * @param {T} value company data, or anything else that was decrypted
 * @returns {T} the same value
 * @throws when it was written by a newer format than this server knows
 */
export function assertReadableFormat(value) {
  const format = /** @type {{ dataFormat?: unknown } | null} */ (value)?.dataFormat;
  if (Number(format) > DATA_FORMAT) {
    const message = 'This company was saved by a newer version of the app. Run that version, or restore the backup '
      + 'taken before the upgrade.';
    throw Object.assign(new Error(message), { status: 422, code: 'data_too_new' });
  }
  return value;
}

/**
 * Company data as it is to be stored.
 * @template {object | null | undefined} T
 * @param {T} data
 * @returns {T}
 */
export function stampFormat(data) {
  assertReadableFormat(data);
  const ledger = /** @type {{ ledger?: { type: string }[] } | null | undefined} */ (data)?.ledger;
  const newer = Array.isArray(ledger) && ledger.some((e) => !FIRST_TYPES.has(e?.type));
  return data && newer ? { ...data, dataFormat: DATA_FORMAT } : data;
}
