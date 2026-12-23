// @ts-check
// Vercel Node function: every /api/v1/* route (see api/_lib/publicApi.js and API.md).
import { handleApi } from '../_lib/publicApi.js';
import { toRequest, sendResponse } from '../_lib/bridge.js';

/**
 * @param {import('node:http').IncomingMessage} req
 * @param {import('node:http').ServerResponse} res
 */
export default async function handler(req, res) {
  await sendResponse(res, await handleApi(toRequest(req), process.env));
}
