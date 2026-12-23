// @ts-check
// The notice records, in the account store's database or memory. Kept apart from company data so that restoring an
// old version of the company never switches an email back on.

/**
 * @typedef {object} NoticeStore
 * @property {(companyId: string, type: string, id: string) => Promise<any>} get the record, or null
 * @property {(companyId: string, type: string) => Promise<any[]>} list every record of a type
 * @property {(companyId: string, type: string, id: string, value: unknown) => Promise<void>} put
 * @property {(companyId: string, type: string, id: string) => Promise<void>} del
 */

/**
 * @param {any} accounts an account store (accounts/store.js)
 * @returns {NoticeStore}
 */
export function noticeStore(accounts) {
  return typeof accounts.q === 'function' ? postgres(accounts) : memory(accounts);
}

/** @returns {NoticeStore} */
function postgres(/** @type {any} */ accounts) {
  const where = 'company_id=$1 AND type=$2';
  return {
    async get(companyId, type, id) {
      const r = await accounts.q(`SELECT data FROM notice_records WHERE ${where} AND id=$3`, [companyId, type, id]);
      return r.rows[0]?.data ?? null;
    },
    async list(companyId, type) {
      const r = await accounts.q(`SELECT data FROM notice_records WHERE ${where} ORDER BY id`, [companyId, type]);
      return r.rows.map((/** @type {{ data: any }} */ x) => x.data);
    },
    async put(companyId, type, id, value) {
      await accounts.q('INSERT INTO notice_records (company_id, type, id, data) VALUES ($1,$2,$3,$4) ' +
        'ON CONFLICT (company_id, type, id) DO UPDATE SET data=EXCLUDED.data',
      [companyId, type, id, JSON.stringify(value)]);
    },
    async del(companyId, type, id) {
      await accounts.q(`DELETE FROM notice_records WHERE ${where} AND id=$3`, [companyId, type, id]);
    },
  };
}

/** @returns {NoticeStore} */
function memory(/** @type {any} */ accounts) {
  const rows = (/** @type {string} */ companyId, /** @type {string} */ type) => {
    const all = (accounts.d.notices ||= {});
    const company = (all[companyId] ||= {});
    return (company[type] ||= {});
  };
  const copy = (/** @type {unknown} */ v) => (v === undefined ? null : JSON.parse(JSON.stringify(v)));
  return {
    get: async (companyId, type, id) => copy(rows(companyId, type)[id]),
    list: async (companyId, type) => Object.keys(rows(companyId, type)).sort()
      .map((id) => copy(rows(companyId, type)[id])),
    async put(companyId, type, id, value) {
      rows(companyId, type)[id] = copy(value);
      accounts._changed();
    },
    async del(companyId, type, id) {
      delete rows(companyId, type)[id];
      accounts._changed();
    },
  };
}
