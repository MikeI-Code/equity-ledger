// @ts-check
// Single sign-on on the sign-in page: the button, and what to say when the provider sends the browser back.
import * as store from './store.js';
import { escapeHtml as esc } from './formKit.js';

const MESSAGES = /** @type {Record<string, string>} */ ({
  'sso-unavailable': 'Single sign-on cannot be reached just now. Try again, or sign in with your password.',
  'sso-expired': 'That sign-in took too long or was opened in another browser. Start again.',
  'sso-unverified': 'Your provider has not verified your email address, so it cannot be used here.',
  'sso-no-access': 'No account here can be used with that sign-in. Ask for an invitation, accept it, then try again.',
  'sso-link': 'An account with your address already exists here. Sign in below with its password, once, to connect '
    + 'single sign-on to it. If you did not create that account, do not use it: tell your administrator.',
  'sso-locked': 'This account is locked after too many attempts. Try again in 15 minutes.',
  'sso-failed': 'Single sign-on did not work. Try again, or sign in with your password.',
});

/**
 * The button under the password form, with the reason the last attempt failed.
 * @param {string | undefined} code from the address
 * @returns {string} '' when the server has no single sign-on
 */
export function ssoLoginHtml(code) {
  const sso = /** @type {{label: string} | null} */ (store.serverMode() ? store.singleSignOn() : null);
  if (!sso) return '';
  const why = code && Object.hasOwn(MESSAGES, code) ? `<p class="error" role="alert">${esc(MESSAGES[code])}</p>` : '';
  return `${why}<p><a class="btn" href="${esc(store.accountUrl('/sso/start'))}">${esc(sso.label)}</a></p>`;
}
