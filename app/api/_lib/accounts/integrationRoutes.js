// @ts-check
// Routes for connecting other systems, under /api/account/companies/:id. accounts.js has already checked the origin,
// content type and session; each function checks the membership and role itself.
//   GET /api-keys    POST /api-keys    DELETE /api-keys/:kid    owner, admin
import * as apiKeys from './apiKeys.js';

/**
 * @typedef {object} Call
 * @property {import('./store.js').MemoryAccountStore} store
 * @property {{ user: { id: string, email: string } }} auth
 * @property {string} companyId
 * @property {string} sub
 * @property {string} method
 * @property {Record<string, any>} body
 * @property {number} now
 * @property {(status: number, body: unknown) => Response} json
 */

/**
 * @param {Call} c
 * @returns {Promise<Response | null>} null when this is not one of these routes
 */
export async function integrationRoute(c) {
  const { store, auth, companyId, now } = c;
  if (c.sub === '/api-keys' && c.method === 'GET') {
    return c.json(200, await apiKeys.listKeys(store, auth, companyId, now));
  }
  if (c.sub === '/api-keys' && c.method === 'POST') {
    return c.json(200, await apiKeys.createKey(store, auth, companyId, c.body, now));
  }
  const one = c.sub.match(/^\/api-keys\/([^/]+)$/);
  if (one && c.method === 'DELETE') {
    return c.json(200, await apiKeys.revokeKey(store, auth, companyId, decodeURIComponent(one[1]), now));
  }
  return null;
}
