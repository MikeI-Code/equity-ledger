// Vercel Node function: every /api/account/* route (see api/_lib/accounts.js).
import { handleAccount } from '../_lib/accounts.js';
import { toRequest, sendResponse } from '../_lib/bridge.js';

export default async function handler(req, res) {
  await sendResponse(res, await handleAccount(toRequest(req), process.env));
}
