// @ts-check
// Small readers for what a request carries.

/**
 * One cookie's value. One that is not written properly counts as not sent.
 * @param {Request} req
 * @param {string} name
 * @returns {string | null}
 */
export function cookieValue(req, name) {
  for (const part of (req.headers.get('cookie') || '').split(';')) {
    const i = part.indexOf('=');
    if (i < 1 || part.slice(0, i).trim() !== name) continue;
    try {
      return decodeURIComponent(part.slice(i + 1).trim());
    } catch {
      return null;
    }
  }
  return null;
}

/**
 * An address without the slashes at its end.
 * @param {string} text
 */
export function trimSlashes(text) {
  let end = text.length;
  while (end && text[end - 1] === '/') end -= 1;
  return text.slice(0, end);
}

/**
 * The header that saves a file under its own name. A name can hold half a character, which cannot be sent as it is.
 * @param {string} filename
 */
export function attachment(filename) {
  const name = encodeURIComponent(filename.replace(/\p{Surrogate}/gu, '\ufffd'));
  return `attachment; filename*=UTF-8''${name.replace(/['()*]/g, (c) => '%' + c.charCodeAt(0).toString(16))}`;
}
