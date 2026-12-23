// @ts-check
// Turns a filled Word document into the app's own document form (headings, paragraphs, lists, tables, bold and
// italic, signature lines), which the PDF writer and the signing path understand. The layout is simplified. Wording
// is never dropped silently: what cannot be carried over is listed in `blockers`, and sending is then refused.
import { child, children, descendants, textOf } from './officeXml.js';
import { BODY_PART, readPart } from './docxRead.js';
import { numberer } from './docxNumbering.js';
import { MAX_MADE, tooLargeToMake } from './officeZip.js';

/** @typedef {import('./officeXml.js').XmlElement} XmlElement */
/** @typedef {import('./docxRead.js').Docx} Docx */
/** @typedef {{ b?: boolean, i?: boolean, caps?: boolean, hidden?: boolean, struck?: boolean }} Look */
/** @typedef {Look & { numId?: string, level?: number, outline?: number, name?: string }} Style */
/**
 * @typedef {object} Context
 * @property {(id: string | undefined) => Style} style
 * @property {ReturnType<typeof numberer>} number
 * @property {Set<XmlElement>} seen the text elements that reached the output
 * @property {Set<string>} warnings layout that is lost
 * @property {Set<string>} blockers wording that would be lost or changed
 * @property {XmlElement[]} boxes text boxes waiting to be written after their paragraph
 * @property {Map<string, XmlElement>} footnotes
 * @property {string[]} notes the footnotes in the order they are referred to
 * @property {boolean} margin true inside a header or footer
 */

/** Stands where a signature field was filled: the holder's line or the company's. */
export const SIGNATURE_MARKS = { holder: '\ue000', company: '\ue001' };
const MARK = /[\ue000\ue001]/g;
const esc = (/** @type {string} */ s) => s.replace(/[&<>"]/g,
  (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c] || c);

const on = (/** @type {XmlElement | undefined} */ props, /** @type {string} */ name) => {
  const element = props && child(props, name);
  return element ? !['0', 'false', 'none'].includes(element.attrs['w:val'] ?? 'true') : undefined;
};
/** @type {(props: XmlElement | undefined) => Look} */
const look = (props) => Object.fromEntries(Object.entries({
  b: on(props, 'w:b'), i: on(props, 'w:i'), caps: on(props, 'w:caps'), hidden: on(props, 'w:vanish'),
  struck: on(props, 'w:strike') || on(props, 'w:dstrike') || undefined,
}).filter(([, value]) => value !== undefined));
/** @type {(props: XmlElement | undefined) => Style} */
function paragraphProps(props) {
  const num = props && child(props, 'w:numPr');
  const numId = num && child(num, 'w:numId')?.attrs['w:val'];
  const level = num && child(num, 'w:ilvl')?.attrs['w:val'];
  const outline = props && child(props, 'w:outlineLvl')?.attrs['w:val'];
  return {
    ...(numId === undefined ? {} : { numId }),
    ...(level === undefined ? {} : { level: Number(level) }),
    ...(outline === undefined ? {} : { outline: Number(outline) }),
  };
}

/** @type {(root: XmlElement | null) => Context['style']} */
function styles(root) {
  const byId = new Map((root ? children(root, 'w:style') : []).map((s) => [s.attrs['w:styleId'], s]));
  const fallback = [...byId.values()].find((s) => s.attrs['w:type'] === 'paragraph' && s.attrs['w:default'] === '1');
  /** @type {(id: string | undefined, depth: number) => Style} */
  const read = (id, depth) => {
    const element = id === undefined ? fallback : byId.get(id);
    if (!element || depth > 10) return {};
    const parent = child(element, 'w:basedOn')?.attrs['w:val'];
    return {
      ...(parent ? resolve(parent, depth + 1) : {}),
      ...look(child(element, 'w:rPr')),
      ...paragraphProps(child(element, 'w:pPr')),
      name: child(element, 'w:name')?.attrs['w:val'] || '',
    };
  };
  // each style once, however many paragraphs use it
  /** @type {Map<string | undefined, Style>} */
  const known = new Map();
  /** @type {(id: string | undefined, depth?: number) => Style} */
  const resolve = (id, depth = 0) => {
    // reached through another style, a long chain is cut off early, so only a style asked for itself is kept
    if (depth) return read(id, depth);
    let style = known.get(id);
    if (!style) {
      style = read(id, depth);
      known.set(id, style);
    }
    return style;
  };
  return resolve;
}

/** @typedef {{ text: string, b: boolean, i: boolean } | { br: true } | { page: true }} Piece */

/** Records that the text below an element is left out on purpose. */
const skip = (/** @type {Context} */ ctx, /** @type {XmlElement} */ element) => {
  for (const t of descendants(element, 'w:t')) ctx.seen.add(t);
};

/**
 * The text boxes of a drawing, not those inside another box: writing the outer one reaches them. Taking both would
 * write a box again for every box around it, twice as often with each level.
 * @type {(element: XmlElement, found?: XmlElement[]) => XmlElement[]}
 */
const textBoxes = (element, found = []) => {
  for (const node of children(element)) {
    if (node.name === 'w:txbxContent') found.push(node);
    else textBoxes(node, found);
  }
  return found;
};

function drawing(/** @type {Context} */ ctx, /** @type {XmlElement} */ element) {
  const boxes = textBoxes(element);
  if (boxes.length) {
    ctx.boxes.push(...boxes);
    ctx.warnings.add('Text boxes are placed after the paragraph they belong to.');
  } else ctx.warnings.add('Pictures and drawings (such as a logo or a scanned signature) are left out.');
}

/** @type {Record<string, (ctx: Context, node: XmlElement, out: Piece[], style: Look) => void>} */
const IN_RUN = {
  'w:t': (ctx, node, out, style) => {
    ctx.seen.add(node);
    const text = textOf(node);
    out.push({ text: style.caps ? text.toUpperCase() : text, b: !!style.b, i: !!style.i });
  },
  'w:tab': (_, __, out) => out.push({ text: ' ', b: false, i: false }),
  'w:br': (_, node, out) => out.push(node.attrs['w:type'] === 'page' ? { page: true } : { br: true }),
  'w:cr': (_, __, out) => out.push({ br: true }),
  'w:noBreakHyphen': (_, __, out) => out.push({ text: '-', b: false, i: false }),
  'w:sym': (ctx) => ctx.blockers.add('A symbol inserted from a symbol font (for example a tick box) cannot be '
    + 'shown. Type it as ordinary text in Word.'),
  'w:drawing': (ctx, node) => drawing(ctx, node),
  'w:pict': (ctx, node) => drawing(ctx, node),
  'w:footnoteReference': (ctx, node, out) => {
    ctx.notes.push(node.attrs['w:id']);
    out.push({ text: `[${ctx.notes.length}]`, b: false, i: false });
    ctx.warnings.add('Footnotes are listed at the end of the document.');
  },
  'w:endnoteReference': (ctx) => ctx.blockers.add('Endnotes cannot be carried over. Move them into the text.'),
  // one of the two forms Word writes for newer drawings; reading both would repeat the text
  'mc:AlternateContent': (ctx, node, out, style) => {
    const [chosen, ...others] = children(node);
    for (const other of others) skip(ctx, other);
    if (chosen) run(ctx, chosen, out, style);
  },
};

function run(/** @type {Context} */ ctx, /** @type {XmlElement} */ element, /** @type {Piece[]} */ out,
  /** @type {Look} */ inherited) {
  const props = child(element, 'w:rPr');
  const named = props && child(props, 'w:rStyle')?.attrs['w:val'];
  const style = { ...inherited, ...(named ? ctx.style(named) : {}), ...look(props) };
  if (style.hidden) {
    ctx.warnings.add('Hidden text is left out.');
    skip(ctx, element);
    return;
  }
  if (style.struck && textOf(element).trim()) {
    ctx.blockers.add('Some text is struck through. Delete it or remove the strikethrough in Word.');
  }
  for (const node of children(element)) IN_RUN[node.name]?.(ctx, node, out, style);
}

/** The runs of a paragraph, through links, fields and content controls. */
function inline(/** @type {Context} */ ctx, /** @type {XmlElement} */ element, /** @type {Piece[]} */ out,
  /** @type {Look} */ style, /** @type {{ code: string }} */ field) {
  for (const node of children(element)) {
    if (node.name === 'w:pPr') continue;
    if (node.name !== 'w:r') {
      if (node.name === 'mc:AlternateContent') IN_RUN[node.name](ctx, node, out, style);
      else if (ctx.margin && /^\s*(NUM)?PAGE/.test(node.attrs['w:instr'] || '')) skip(ctx, node);
      else inline(ctx, node, out, style, field);
      continue;
    }
    // page numbers in a header or footer mean nothing once the pages are laid out again
    const mark = child(node, 'w:fldChar')?.attrs['w:fldCharType'];
    if (mark === 'begin' || mark === 'end') field.code = '';
    field.code += children(node, 'w:instrText').map(textOf).join('');
    if (ctx.margin && !mark && /^\s*(NUM)?PAGE/.test(field.code)) skip(ctx, node);
    else run(ctx, node, out, style);
  }
}

/** @type {(pieces: Piece[]) => string} */
function piecesHtml(pieces) {
  /** @type {{ html: string, b: boolean, i: boolean }[]} */
  const groups = [];
  for (const piece of pieces) {
    if ('br' in piece) groups.push({ html: '<br>', b: false, i: false });
    if (!('text' in piece)) continue;
    const last = groups[groups.length - 1];
    if (last && last.b === piece.b && last.i === piece.i && last.html !== '<br>') last.html += esc(piece.text);
    else groups.push({ html: esc(piece.text), b: piece.b, i: piece.i });
  }
  return groups.map((g) => {
    const italic = g.i ? `<i>${g.html}</i>` : g.html;
    return g.b ? `<b>${italic}</b>` : italic;
  }).join('');
}

/** `raw` is a table, already written as HTML. */
/** @typedef {{ kind: 'p' | 'li' | 'h1' | 'h2' | 'h3' | 'raw', html: string, pageBreak: boolean }} Block */

function labelOf(/** @type {Context} */ ctx, /** @type {Style} */ style) {
  if (!style.numId || style.numId === '0') return null;
  try {
    return ctx.number(style.numId, style.level || 0);
  } catch (e) {
    ctx.blockers.add(`A list uses the numbering style "${e instanceof Error ? e.message : e}", which cannot be `
      + 'reproduced. Use 1, a, A, i or I numbering.');
    return null;
  }
}

/** @type {(style: Style) => 'p' | 'h1' | 'h2' | 'h3'} */
function headingKind(style) {
  const named = /^heading (\d)/i.exec(style.name || '');
  const level = named ? Number(named[1]) - 1 : style.outline;
  if (/^title$/i.test(style.name || '')) return 'h1';
  if (level === undefined || level > 8) return 'p';
  return /** @type {'h1' | 'h2' | 'h3'} */ (['h1', 'h2', 'h3'][Math.min(level, 2)]);
}

function paragraph(/** @type {Context} */ ctx, /** @type {XmlElement} */ element) {
  const props = child(element, 'w:pPr');
  const styled = ctx.style(props && child(props, 'w:pStyle')?.attrs['w:val']);
  const style = { ...styled, ...paragraphProps(props) };
  /** @type {Piece[]} */
  const pieces = [];
  inline(ctx, element, pieces, styled, { code: '' });
  const label = labelOf(ctx, style);
  const kind = headingKind(style);
  let html = piecesHtml(pieces);
  if (label && !label.bullet && label.label) html = `${esc(label.label)} ${html}`;
  const pageBreak = pieces.some((p) => 'page' in p) || !!(props && on(props, 'w:pageBreakBefore'));
  /** @type {Block} */
  const block = { kind: label?.bullet && kind === 'p' ? 'li' : kind, html, pageBreak };
  return block;
}

const LINES = { '\ue000': 'Holder', '\ue001': 'Company' };
/** Signature lines for the marks in a piece of HTML: each cell is what stands with one mark. */
function signatureBlock(/** @type {string[]} */ cells) {
  return `<div class="sig">${cells.map((cell) => {
    const mark = /** @type {keyof typeof LINES} */ (cell.match(MARK)?.[0]);
    const text = cell.replace(MARK, '').trim();
    return `<div>${text || (mark ? LINES[mark] : '')}</div>`;
  }).join('')}</div>`;
}

/** @type {(blocks: Block[]) => string} */
function blocksHtml(blocks) {
  let html = '';
  let listed = false;
  for (const block of blocks) {
    if (block.kind !== 'li' && listed) html += '</ul>';
    if (block.pageBreak) html += '<div style="page-break-before:always"></div>';
    if (block.kind === 'li' && !listed) html += '<ul>';
    listed = block.kind === 'li';
    if (!block.html.trim()) continue;
    const marks = block.html.match(MARK);
    if (marks) {
      const text = block.html.replace(MARK, '').trim();
      if (marks.length === 1) html += signatureBlock([block.html]);
      else html += (text ? `<p>${text}</p>` : '') + signatureBlock(marks);
    } else html += `<${block.kind}>${block.html}</${block.kind}>`;
  }
  return listed ? `${html}</ul>` : html;
}

/** Cells longer than this, or tables inside tables, would run off a page as a table row. */
const LONG_CELL = 600;

/** @type {(element: XmlElement, name: string) => XmlElement[]} rows or cells, through content controls */
const within = (element, name) => children(element).flatMap((node) => {
  if (node.name === name) return [node];
  return node.name === 'w:sdt' || node.name === 'w:sdtContent' ? within(node, name) : [];
});

function table(/** @type {Context} */ ctx, /** @type {XmlElement} */ element) {
  const rows = within(element, 'w:tr').map((row) => within(row, 'w:tc').map((cell) => blocksOf(ctx, cell)));
  const nested = descendants(element, 'w:tbl').length > 0;
  const long = rows.some((row) => row.some((cell) => cell.map((b) => b.html).join('').length > LONG_CELL));
  if (nested || long) {
    ctx.warnings.add('A table with long text is shown as paragraphs, row by row.');
    return rows.map((row) => row.map(render).join('')).join('');
  }
  let html = '';
  let open = false;
  for (const row of rows) {
    const cells = row.map((cell) => cell.filter((b) => b.html.trim())
      .map((b) => (b.kind === 'li' ? `• ${b.html}` : b.html)).join('<br>'));
    if (cells.some((cell) => cell.match(MARK))) {
      html += (open ? '</table>' : '') + signatureBlock(cells);
      open = false;
    } else {
      html += `${open ? '' : '<table>'}<tr>${cells.map((cell) => `<td>${cell}</td>`).join('')}</tr>`;
      open = true;
    }
  }
  return open ? `${html}</table>` : html;
}

/** @type {(ctx: Context, element: XmlElement) => Block[]} */
function blocksOf(ctx, element) {
  /** @type {Block[]} */
  const blocks = [];
  for (const node of children(element)) {
    if (node.name === 'w:p') {
      blocks.push(paragraph(ctx, node));
      // one at a time: spreading a very long list into one call runs out of stack
      for (const box of ctx.boxes.splice(0)) for (const block of blocksOf(ctx, box)) blocks.push(block);
    } else if (node.name === 'w:tbl') {
      blocks.push({ kind: 'raw', html: table(ctx, node), pageBreak: false });
    } else if (node.name === 'w:sdt' || node.name === 'w:sdtContent' || node.name === 'w:customXml') {
      blocks.push(...blocksOf(ctx, node));
    }
  }
  return blocks;
}

/** @type {(blocks: Block[]) => string} */
function render(blocks) {
  /** @type {string[]} */
  const out = [];
  /** @type {Block[]} */
  let run = [];
  for (const block of blocks) {
    if (block.kind === 'raw') {
      out.push(blocksHtml(run), block.html);
      run = [];
    } else run.push(block);
  }
  out.push(blocksHtml(run));
  return out.join('');
}

/** Characters the PDF's fonts cannot print (they would come out as question marks). */
export function unprintableCharacters(/** @type {string} */ text) {
  // Windows-1252, what the PDF's standard fonts hold, and the few pdf.js writes another way
  const extra = '€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ→←≤≥−✓‑\u2007\u2009\u202f\u200b\ue000\ue001';
  const found = new Set();
  for (const c of text) {
    const code = c.codePointAt(0) || 0;
    if (!(code === 9 || code === 10 || code === 13 || (code >= 32 && code < 127) || (code >= 160 && code < 256)
      || extra.includes(c))) found.add(c);
  }
  return [...found];
}

const MAX_NOTES = 1000;
const MARGIN_PART = /^word\/(header|footer)\d*\.xml$/;

/** @type {(ctx: Context, docx: Docx, kind: 'header' | 'footer') => string} */
function marginText(ctx, docx, kind) {
  const texts = [...docx.parts].filter(([name]) => MARGIN_PART.test(name) && name.startsWith(`word/${kind}`))
    .map(([, root]) => render(blocksOf({ ...ctx, margin: true }, root)));
  // the same header is often stored for first, odd and even pages
  return [...new Set(texts.filter((html) => html.replace(/<[^>]*>/g, '').trim()))].join('');
}

/**
 * @param {Docx} docx a filled document
 * @returns {{ body: string, warnings: string[], blockers: string[] }} the content of the app's document
 */
export function docxToHtml(docx) {
  const style = styles(readPart(docx, 'word/styles.xml'));
  const footnotes = docx.parts.get('word/footnotes.xml');
  /** @type {Context} */
  const ctx = {
    style,
    number: numberer(readPart(docx, 'word/numbering.xml'), (id) => style(id).numId),
    seen: new Set(), warnings: new Set(), blockers: new Set(), boxes: [], notes: [], margin: false,
    footnotes: new Map((footnotes ? children(footnotes, 'w:footnote') : []).map((f) => [f.attrs['w:id'], f])),
  };
  const root = /** @type {XmlElement} */ (docx.parts.get(BODY_PART));
  const header = marginText(ctx, docx, 'header');
  const main = render(blocksOf(ctx, /** @type {XmlElement} */ (child(root, 'w:body') || root)));
  // a footnote referred to many times is written out each time, but worked out once
  /** @type {Map<string, string>} */
  const written = new Map();
  let noted = 0;
  const noteText = (/** @type {string} */ id) => {
    const note = ctx.footnotes.get(id);
    const text = written.get(id) ?? (note ? blocksOf(ctx, note).map((b) => b.html).join(' ') : '');
    written.set(id, text);
    noted += text.length;
    if (noted > MAX_MADE) throw tooLargeToMake();
    return text;
  };
  if (ctx.notes.length > MAX_NOTES) ctx.blockers.add(`At most ${MAX_NOTES} footnotes can be carried over.`);
  const notes = ctx.notes.slice(0, MAX_NOTES).map((id, i) => `<p>[${i + 1}] ${noteText(id)}</p>`).join('');
  const footer = marginText(ctx, docx, 'footer');
  if (header || footer) ctx.warnings.add('Headers and footers appear once, at the start and end of the document.');
  if (descendants(root, 'w:t').some((t) => !ctx.seen.has(t) && textOf(t).trim())) {
    ctx.blockers.add('Some of the text in this document could not be carried over.');
  }
  if (descendants(root, 'm:t').length) ctx.blockers.add('Equations cannot be carried over. Write them as text.');
  if (descendants(root, 'w:gridSpan').length || descendants(root, 'w:vMerge').length) {
    ctx.warnings.add('Merged table cells are shown unmerged.');
  }
  const body = header + main + (notes ? `<hr>${notes}` : '') + (footer ? `<hr>${footer}` : '');
  const bad = unprintableCharacters(body);
  if (bad.length) {
    ctx.blockers.add(`The PDF cannot print these characters: ${bad.slice(0, 12).join(' ')}. `
      + 'Replace them, or download the Word file instead.');
  }
  return { body, warnings: [...ctx.warnings], blockers: [...ctx.blockers] };
}

/**
 * A whole document around that content. It adds no wording of its own, so that what is signed is the template's.
 * @param {string} title
 * @param {string} body
 */
export function documentPage(title, body) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${esc(title)}</title><style>
  body { font: 15px/1.55 Georgia, serif; color: #222; max-width: 760px; margin: 40px auto; padding: 0 24px; }
  table { width: 100%; border-collapse: collapse; margin: 12px 0; }
  td { padding: 6px 8px; border-bottom: 1px solid #ccc; vertical-align: top; }
  .sig { display: grid; grid-template-columns: 1fr 1fr; gap: 40px; margin-top: 48px; }
  .sig div { border-top: 1px solid #333; padding-top: 6px; }
  @media print { .noprint { display: none; } body { margin: 0 auto; } }
  </style></head><body><p class="noprint"><button onclick="print()">Print or save as PDF</button></p>${body}
  </body></html>`;
}
