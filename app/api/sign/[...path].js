// Vercel Node function: every /api/sign/* route (see api/_lib/bridge.js).
import { handleSign, toRequest, sendResponse } from '../_lib/bridge.js';

export default async function handler(req, res) {
  await sendResponse(res, await handleSign(toRequest(req), process.env));
}
