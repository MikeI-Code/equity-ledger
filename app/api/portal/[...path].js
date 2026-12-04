// Vercel Node function: every /api/portal/* route (see api/_lib/portal.js).
import { handlePortal } from '../_lib/portal.js';
import { toRequest, sendResponse } from '../_lib/bridge.js';

export default async function handler(req, res) {
  await sendResponse(res, await handlePortal(toRequest(req), process.env));
}
