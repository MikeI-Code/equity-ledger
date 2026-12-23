// @ts-check
// What this app needs to read its own OCF files back exactly, kept in the comments OCF allows on every object.
// One line per mark: `el:name key=value ...`. Other tools ignore them; a file from elsewhere has none.

const LINE = /^el:([a-z_]+)((?: [A-Za-z_]+=\S*)*)$/;

/**
 * @param {string} name
 * @param {Record<string, unknown>} [fields] values left out when undefined or null; objects are kept as JSON
 * @returns {string}
 */
export function mark(name, fields = {}) {
  const parts = Object.entries(fields).filter(([, value]) => value !== undefined && value !== null)
    .map(([key, value]) => {
      const text = typeof value === 'object' ? JSON.stringify(value) : String(value);
      return ` ${key}=${encodeURIComponent(text)}`;
    });
  return `el:${name}${parts.join('')}`;
}

const decoded = (/** @type {string} */ text) => {
  try {
    return decodeURIComponent(text);
  } catch {
    return '';
  }
};

/**
 * The marks on an OCF object, by name.
 * @param {{ comments?: unknown } | undefined | null} item
 * @returns {Record<string, Record<string, string>>}
 */
export function marksOf(item) {
  /** @type {Record<string, Record<string, string>>} */
  const found = {};
  const comments = Array.isArray(item?.comments) ? item.comments : [];
  for (const comment of comments) {
    const match = typeof comment === 'string' ? LINE.exec(comment) : null;
    if (!match) continue;
    const pairs = match[2].trim().split(' ').filter(Boolean).map((pair) => {
      const at = pair.indexOf('=');
      return [pair.slice(0, at), decoded(pair.slice(at + 1))];
    });
    found[match[1]] = Object.fromEntries(pairs);
  }
  return found;
}

/** Whether a comment is a mark, so that it is not shown as a person's note. */
export const isMark = (/** @type {unknown} */ comment) => typeof comment === 'string' && LINE.test(comment);

/** Adds comments to an OCF object, keeping those it has. */
export function addComments(/** @type {Record<string, any>} */ item, /** @type {string[]} */ ...comments) {
  if (comments.length) item.comments = [...(item.comments || []), ...comments];
  return item;
}
