// @ts-check
// Test support: signed-in people against the real account handler, with no network.

export const ORIGIN = 'https://equity.example.test';

/**
 * @param {(req: Request, env: any, deps: any) => Promise<Response>} handle handleAccount
 * @param {Record<string, string>} env
 * @param {object} store
 */
export function accountClient(handle, env, store) {
  const person = (cookie = '') => {
    const call = async (/** @type {string} */ method, /** @type {string} */ path, /** @type {object} */ body,
      /** @type {Record<string, string>} */ extra = {}) => {
      const headers = { origin: ORIGIN, 'content-type': 'application/json', ...(cookie ? { cookie } : {}), ...extra };
      const init = { method, headers, ...(method === 'GET' ? {} : { body: JSON.stringify(body || {}) }) };
      const res = await handle(new Request(ORIGIN + '/api/account' + path, init), env, { store });
      return {
        status: res.status,
        body: /** @type {any} */ (await res.json()),
        cookie: res.headers.get('set-cookie')?.split(';')[0] || '',
      };
    };
    return {
      cookie,
      get: (/** @type {string} */ path) => call('GET', path, {}),
      put: (/** @type {string} */ path, /** @type {object} */ body, /** @type {Record<string, string>} */ headers) => (
        call('PUT', path, body, headers)
      ),
      post: (/** @type {string} */ path, /** @type {object} */ body) => call('POST', path, body),
      patch: (/** @type {string} */ path, /** @type {object} */ body) => call('PATCH', path, body),
      del: (/** @type {string} */ path) => call('DELETE', path, {}),
    };
  };
  const signUp = async (/** @type {string} */ email, extra = {}) => {
    const body = { name: email, email, password: 'a-long-password', ...extra };
    const res = await person().post('/signup', body);
    if (res.status !== 200) throw new Error('sign-up failed: ' + JSON.stringify(res.body));
    return person(res.cookie);
  };
  return {
    person,
    signUp,
    /** Invite someone into a built-in role and have them accept. */
    async invite(/** @type {any} */ by, /** @type {string} */ base, /** @type {string} */ email,
      /** @type {string} */ role) {
      const invite = (await by.post(base + '/invites', { email, role })).body;
      const member = await signUp(email, { inviteToken: invite.token });
      const accepted = await member.post('/invites/accept', { token: invite.token });
      if (accepted.status !== 200) throw new Error('accept failed: ' + JSON.stringify(accepted.body));
      return member;
    },
  };
}
