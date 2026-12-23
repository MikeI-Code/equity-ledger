// @ts-check
// HTTP routes of custom roles, under /api/account/companies/:id. accounts.js has already checked the origin,
// content type and session; each function below checks the membership and role itself.
//   GET    /roles              owner, admin: the definitions
//   POST   /roles              owner: create          PUT /roles/:rid replace    DELETE /roles/:rid
//   POST   /roles/preview      owner: what a definition would show
//   POST   /access-invites     owner: {email, roleId}
//   PUT    /members/:uid/access  owner: {roleId}
//   GET    /access             custom role: my view   GET /access/export.csv
//   POST   /access/changes     custom role: {op, args} with If-Match
import * as roles from './access.js';
import { putRoleChange } from './ledgerWrites.js';

/**
 * @typedef {roles.Target & {
 *   sub: string, method: string, body: Record<string, any>, ifMatch: string,
 *   json: (status: number, body: unknown, headers?: Record<string, string>) => Response,
 *   invited: (invite: {token: string}) => object,
 *   portal?: () => Promise<any>,
 * }} Call
 */

async function invite(/** @type {Call} */ c) {
  return c.json(200, c.invited(await roles.inviteToRole(c, c.body)));
}

async function change(/** @type {Call} */ c) {
  const sent = { op: c.body.op, args: c.body.args, ifMatch: c.ifMatch };
  return c.json(200, await putRoleChange(c.store, c.keys, c.auth, c.companyId, sent, c.now, c.portal));
}

async function exportCsv(/** @type {Call} */ c) {
  return new Response(await roles.exportView(c), {
    status: 200,
    headers: {
      'content-type': 'text/csv; charset=utf-8', 'content-disposition': 'attachment; filename="my-access.csv"',
      'cache-control': 'no-store', 'x-content-type-options': 'nosniff',
    },
  });
}

/** @type {Record<string, (c: Call) => Promise<Response>>} */
const FIXED = {
  'GET /roles': async (c) => c.json(200, await roles.listRoles(c)),
  'POST /roles': async (c) => c.json(200, await roles.saveRole(c, null, c.body)),
  'POST /roles/preview': async (c) => c.json(200, await roles.previewRole(c, c.body)),
  'POST /access-invites': invite,
  'GET /access': async (c) => c.json(200, await roles.myView(c)),
  'GET /access/export.csv': exportCsv,
  'POST /access/changes': change,
};

/**
 * @param {Call} c
 * @returns {Promise<Response | null>} null when this is not one of these routes
 */
export async function accessRoute(c) {
  const key = `${c.method} ${c.sub}`;
  if (Object.hasOwn(FIXED, key)) return FIXED[key](c);
  const role = c.sub.match(/^\/roles\/([^/]+)$/);
  if (role && c.method === 'PUT') return c.json(200, await roles.saveRole(c, decodeURIComponent(role[1]), c.body));
  if (role && c.method === 'DELETE') return c.json(200, await roles.deleteRole(c, decodeURIComponent(role[1])));
  const member = c.sub.match(/^\/members\/([^/]+)\/access$/);
  if (member && c.method === 'PUT') {
    const userId = decodeURIComponent(member[1]);
    return c.json(200, await roles.assignRole(c, userId, String(c.body.roleId || '')));
  }
  return null;
}
