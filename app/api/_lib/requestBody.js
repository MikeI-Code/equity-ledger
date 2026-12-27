// @ts-check
// Reads request bodies up to a limit and stops there, so a large or endless one is never held in memory. The length
// a sender declares is only a hint: a body sent in pieces has none.

/** A problem the HTTP layers answer with its own status and code. */
class BodyError extends Error {
  constructor(/** @type {string} */ message) {
    super(message);
    this.status = 413;
    this.code = 'payload_too_large';
  }
}

const MB = 1024 * 1024;
const filesOver = (/** @type {number} */ max) => `Files may be at most ${Math.floor(max / MB)} MB.`;

/**
 * @param {Request} req
 * @param {number} max bytes
 * @param {string} [message] said when there is more
 * @returns {Promise<Buffer>}
 */
export async function readCapped(req, max, message = filesOver(max)) {
  if (Number(req.headers.get('content-length') || 0) > max) throw new BodyError(message);
  if (!req.body) return Buffer.alloc(0);
  const chunks = [];
  let size = 0;
  const reader = req.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return Buffer.concat(chunks);
    size += value.length;
    // not cancelled: that would cut the connection before the sender reads why (see sendResponse in bridge.js)
    if (size > max) throw new BodyError(message);
    chunks.push(Buffer.from(value));
  }
}

/** The most a JSON request may hold: a company's data (5 MB) with room around it. */
export const MAX_JSON = 6 * MB;

/**
 * @param {Request} req
 * @param {number} [max] bytes
 * @returns {Promise<string>}
 */
export async function readText(req, max = MAX_JSON) {
  const bytes = await readCapped(req, max, 'Request too large.');
  return new TextDecoder().decode(bytes);
}
