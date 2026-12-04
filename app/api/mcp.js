// Vercel Node function: POST /api/mcp (see api/_lib/mcp.js and MCP.md).
import { handleMcp } from './_lib/mcp.js';
import { toRequest, sendResponse } from './_lib/bridge.js';

export default async function handler(req, res) {
  await sendResponse(res, await handleMcp(toRequest(req), process.env));
}
