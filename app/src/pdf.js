// Turns one of our rendered document HTML strings (see docs.js page() / templates.js renderTemplate())
// into a real text PDF in the browser (or Node), using pdf-lib. No DOM needed: a small tolerant tag
// reader handles the tags the templates use (h1-h3, p, ul/ol/li, b/strong, i/em, br, table/tr/th/td,
// .sub, .note, .sig blocks). A dedicated "Signatures" page is always appended, laid out at fixed
// coordinates, so SignuDoc fields can be placed exactly (fractions of the page, top-left origin). A document with one signer
// can instead be signed in place: `<div class="sig" data-sign="signature date">` puts those fields on the lines of its cells, in
// order, and no Signatures page is added (the 83(b) election, which is mailed to the IRS on its own page).
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';

export const PAGE = { w: 612, h: 792, margin: 72 };
export const SIG_LAYOUT = {
  top: 150,          // first row's top, points from the page top
  rowH: 110,
  perPage: 5,
  sig: { x: 72, w: 230, dy: 16, h: 44 },
  name: { x: 324, w: 140, dy: 38, h: 20 },
  date: { x: 480, w: 60, dy: 38, h: 20 },
};
const r4 = (x) => Math.round(x * 10000) / 10000;

// ---------- HTML to blocks ----------
const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', middot: '·', ndash: '–', mdash: '—', rarr: '->', larr: '<-', hellip: '...', lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”', times: 'x', copy: '©', sect: '§' };
const decode = (s) => s.replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (m, e) => {
  if (e[0] === '#') { const c = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10); return Number.isFinite(c) ? String.fromCodePoint(c) : ''; }
  return ENT[e.toLowerCase()] ?? m;
});
const FALLBACK = { '→': '->', '←': '<-', '≤': '<=', '≥': '>=', '−': '-', '✓': 'x', '•': '•', ' ': ' ', ' ': ' ', ' ': ' ', '‑': '-', '​': '', '…': '...' };

// Returns blocks: {type: h1|h2|h3|p|sub|note|li|row|sig|rule, runs?:[{t,b,i}], cells?, ordered?, n?}
export function htmlToBlocks(html) {
  let src = String(html || '');
  src = src.replace(/<!--[\s\S]*?-->/g, '').replace(/<(head|style|script|button)\b[\s\S]*?<\/\1>/gi, '');
  const bm = src.match(/<body\b[^>]*>([\s\S]*)<\/body>/i); if (bm) src = bm[1];
  const blocks = [];
  let runs = [], bold = 0, ital = 0, cur = null, skip = 0, lists = [], row = null, cell = null, sig = null, sigCell = null, divStack = [];
  const flushRuns = () => {
    // collapse whitespace, trim ends
    const out = []; let started = false;
    for (const r of runs) {
      if (r.br) { if (started) out.push(r); continue; } // a <br>
      let t = r.t.replace(/\s+/g, ' ');
      if (!started) { t = t.replace(/^ /, ''); if (!t) continue; started = true; }
      out.push({ ...r, t });
    }
    while (out.length && !out[out.length - 1].t.trim()) out.pop();
    if (out.length) out[out.length - 1].t = out[out.length - 1].t.replace(/ $/, '');
    runs = []; return out;
  };
  const closeBlock = () => {
    if (!cur) return;
    const rs = flushRuns();
    if (rs.length) {
      if (cur.type === 'li') { const l = lists[lists.length - 1]; if (l) l.n++; blocks.push({ type: 'li', runs: rs, ordered: l?.ordered, n: l?.n || 1, depth: Math.max(0, lists.length - 1) }); }
      else blocks.push({ type: cur.type, runs: rs });
    }
    cur = null;
  };
  const re = /<(\/?)([a-z0-9]+)([^>]*)>|([^<]+)/gi; let m;
  while ((m = re.exec(src))) {
    if (m[4] != null) {
      if (skip) continue;
      const t = decode(m[4]);
      if (cell) cell.runs.push({ t, b: !!bold || cell.th, i: !!ital });
      else if (sigCell) sigCell.runs.push({ t, b: !!bold, i: !!ital });
      else if (sig && !sigCell) { /* stray text inside sig wrapper */ }
      else { if (!cur && t.trim()) cur = { type: 'p' }; runs.push({ t, b: !!bold, i: !!ital }); }
      continue;
    }
    const close = !!m[1], tag = m[2].toLowerCase(), attrs = m[3] || '';
    const cls = (attrs.match(/class\s*=\s*["']([^"']*)["']/i) || [])[1] || '';
    if (tag === 'b' || tag === 'strong') { bold += close ? -1 : 1; continue; }
    if (tag === 'i' || tag === 'em') { ital += close ? -1 : 1; continue; }
    if (tag === 'br') { if (cell) cell.runs.push({ t: '\n' }); else if (sigCell) sigCell.runs.push({ t: '\n' }); else runs.push({ t: '\n', br: true }); continue; }
    if (/\bnoprint\b/.test(cls) && !close) { skip++; divStack.push('skip:' + tag); continue; }
    if (close && divStack.length && divStack[divStack.length - 1] === 'skip:' + tag) { skip--; divStack.pop(); continue; }
    if (skip) continue;
    // sig blocks: <div class="sig"><div>cell</div><div>cell</div></div>
    if (tag === 'div') {
      if (!close) {
        if (/\bsig\b/.test(cls) && !sig) { closeBlock(); sig = { cells: [], sign: ((attrs.match(/data-sign\s*=\s*["']([^"']*)["']/i) || [])[1] || '').split(' ').filter(Boolean) }; divStack.push('sig'); }
        else if (!sig && /page-break-before\s*:\s*always/i.test(attrs)) { closeBlock(); blocks.push({ type: 'break' }); divStack.push('div'); }
        else if (sig && !sigCell) { sigCell = { runs: [] }; divStack.push('sigcell'); }
        else divStack.push('div');
      } else {
        const top = divStack.pop();
        if (top === 'sigcell' && sigCell) { sig.cells.push(sigCell.runs); sigCell = null; }
        else if (top === 'sig' && sig) { blocks.push({ type: 'sig', cells: sig.cells.map(c => cellRuns(c)), ...(sig.sign.length ? { sign: sig.sign } : {}) }); sig = null; }
        else if (!sig) closeBlock();
      }
      continue;
    }
    if (sig) continue;
    if (tag === 'table') { closeBlock(); continue; }
    if (tag === 'tr') {
      if (!close) { closeBlock(); row = { cells: [] }; } else if (row) { if (row.cells.length) blocks.push({ type: 'row', cells: row.cells.map(c => ({ runs: cellRuns(c.runs), th: c.th, right: c.right })) }); row = null; }
      continue;
    }
    if (tag === 'td' || tag === 'th') {
      if (!close) cell = { runs: [], th: tag === 'th', right: /\br\b/.test(cls) }; else if (cell && row) { row.cells.push(cell); cell = null; }
      continue;
    }
    if (cell) continue;
    if (tag === 'ul' || tag === 'ol') { closeBlock(); if (!close) lists.push({ ordered: tag === 'ol', n: 0 }); else lists.pop(); continue; }
    if (tag === 'li') { closeBlock(); if (!close) cur = { type: 'li' }; else closeBlock(); continue; }
    if (tag === 'h1' || tag === 'h2' || tag === 'h3' || tag === 'h4') { closeBlock(); if (!close) cur = { type: tag === 'h4' ? 'h3' : tag }; else closeBlock(); continue; }
    if (tag === 'p') { closeBlock(); if (!close) cur = { type: /\bsub\b/.test(cls) ? 'sub' : /\bnote\b/.test(cls) ? 'note' : 'p' }; else closeBlock(); continue; }
    if (tag === 'pre') { closeBlock(); if (!close) cur = { type: 'p' }; else closeBlock(); continue; }
    if (tag === 'hr') { closeBlock(); blocks.push({ type: 'rule' }); continue; }
  }
  closeBlock();
  return blocks;
}
function cellRuns(runs) {
  // collapse whitespace but keep explicit newlines
  const out = [];
  for (const r of runs) { if (r.t === '\n') { out.push(r); continue; } const t = r.t.replace(/\s+/g, ' '); if (t) out.push({ ...r, t }); }
  while (out.length && !out[0].t.trim() && out[0].t !== '\n') out.shift();
  while (out.length && !out[out.length - 1].t.trim() && out[out.length - 1].t !== '\n') out.pop();
  if (out.length) { out[0] = { ...out[0], t: out[0].t.replace(/^ /, '') }; const l = out[out.length - 1]; out[out.length - 1] = { ...l, t: l.t.replace(/ $/, '') }; }
  return out;
}

// ---------- layout ----------
const STYLE = {
  h1: { size: 20, lead: 26, before: 0, after: 4, align: 'center', bold: true },
  h2: { size: 13, lead: 17, before: 14, after: 4, bold: true },
  h3: { size: 11.5, lead: 15, before: 10, after: 3, bold: true },
  p: { size: 10.5, lead: 14.5, before: 0, after: 7 },
  sub: { size: 10.5, lead: 14, before: 0, after: 16, align: 'center', gray: true },
  note: { size: 8.5, lead: 11.5, before: 10, after: 6, gray: true },
  li: { size: 10.5, lead: 14.5, before: 0, after: 3 },
};

export async function renderPdf(html, { title = 'Document', signers = [], author = 'Equity Ledger', signaturePage = true } = {}) {
  const pdf = await PDFDocument.create();
  // fixed dates so the same input always produces identical bytes (safe Idempotency-Key retries)
  const fixed = new Date(Date.UTC(2000, 0, 1));
  pdf.setCreationDate(fixed); pdf.setModificationDate(fixed);
  pdf.setTitle(String(title)); pdf.setAuthor(author); pdf.setProducer('Equity Ledger'); pdf.setCreator('Equity Ledger');
  const fonts = {
    r: await pdf.embedFont(StandardFonts.TimesRoman), b: await pdf.embedFont(StandardFonts.TimesRomanBold),
    i: await pdf.embedFont(StandardFonts.TimesRomanItalic), bi: await pdf.embedFont(StandardFonts.TimesRomanBoldItalic),
  };
  const charset = new Set(fonts.r.getCharacterSet());
  const clean = (s) => { let o = ''; for (const ch of s) { const cp = ch.codePointAt(0); o += charset.has(cp) ? ch : (FALLBACK[ch] ?? (ch === '\n' ? '\n' : '?')); } return o; };
  const fontOf = (r, forceBold) => fonts[(r.b || forceBold ? 'b' : '') + (r.i ? 'i' : '') || 'r'];
  const contentW = PAGE.w - 2 * PAGE.margin, bottom = PAGE.h - PAGE.margin;

  let page = null, y = 0, bodyPages = 0;
  const newPage = () => { page = pdf.addPage([PAGE.w, PAGE.h]); y = PAGE.margin; bodyPages++; };
  const ensure = (h) => { if (!page || y + h > bottom) newPage(); };

  // words with fonts, wrapped to a width -> lines of [{text,font}]
  const wrap = (runs, size, width, forceBold) => {
    const words = [];
    for (const r of runs) {
      const t = clean(r.t); const f = fontOf(r, forceBold);
      const parts = t.split(/(\n|\s+)/);
      for (const p of parts) { if (p === '') continue; if (p === '\n') words.push({ nl: true }); else if (/^\s+$/.test(p)) words.push({ sp: true, font: f }); else words.push({ text: p, font: f }); }
    }
    const lines = []; let line = [], w = 0, pendingSpace = null;
    const push = () => { lines.push(line); line = []; w = 0; pendingSpace = null; };
    for (const wd of words) {
      if (wd.nl) { push(); continue; }
      if (wd.sp) { if (line.length) pendingSpace = wd; continue; }
      let pieces = [wd.text];
      // break very long tokens
      if (wd.font.widthOfTextAtSize(wd.text, size) > width) { pieces = []; let acc = ''; for (const ch of wd.text) { if (wd.font.widthOfTextAtSize(acc + ch, size) > width) { pieces.push(acc); acc = ch; } else acc += ch; } if (acc) pieces.push(acc); }
      for (const pc of pieces) {
        const pw = wd.font.widthOfTextAtSize(pc, size);
        const sw = pendingSpace ? pendingSpace.font.widthOfTextAtSize(' ', size) : 0;
        if (line.length && w + sw + pw > width) push();
        if (line.length && pendingSpace) { line.push({ text: ' ', font: pendingSpace.font }); w += sw; }
        pendingSpace = null; line.push({ text: pc, font: wd.font }); w += pw;
      }
    }
    if (line.length || !lines.length) lines.push(line);
    return lines;
  };
  const drawLine = (line, x, yTop, size, color, align, width) => {
    let lw = 0; for (const s of line) lw += s.font.widthOfTextAtSize(s.text, size);
    let cx = align === 'center' ? x + (width - lw) / 2 : align === 'right' ? x + width - lw : x;
    for (const s of line) { page.drawText(s.text, { x: cx, y: PAGE.h - yTop - size * 0.82, size, font: s.font, color }); cx += s.font.widthOfTextAtSize(s.text, size); }
  };
  const black = rgb(0.1, 0.1, 0.1), gray = rgb(0.4, 0.4, 0.4), rule = rgb(0.75, 0.75, 0.75);

  const blocks = htmlToBlocks(html), inPlace = [];
  for (const b of blocks) {
    if (b.type === 'break') { if (page && y > PAGE.margin) newPage(); continue; }
    if (b.type === 'rule') { ensure(10); page.drawLine({ start: { x: PAGE.margin, y: PAGE.h - y - 4 }, end: { x: PAGE.w - PAGE.margin, y: PAGE.h - y - 4 }, thickness: 0.5, color: rule }); y += 10; continue; }
    if (b.type === 'row') {
      const n = b.cells.length, cw = contentW / n, pad = 4, size = 9.5, lead = 12.5;
      const wrapped = b.cells.map(c => wrap(c.runs, size, cw - 2 * pad, c.th));
      const h = Math.max(...wrapped.map(l => l.length)) * lead + 7;
      ensure(h);
      wrapped.forEach((lines, ci) => lines.forEach((ln, li) => drawLine(ln, PAGE.margin + ci * cw + pad, y + 3 + li * lead, size, black, b.cells[ci].right ? 'right' : 'left', cw - 2 * pad)));
      page.drawLine({ start: { x: PAGE.margin, y: PAGE.h - y - h }, end: { x: PAGE.w - PAGE.margin, y: PAGE.h - y - h }, thickness: 0.4, color: rule });
      y += h; continue;
    }
    if (b.type === 'sig') {
      const n = Math.max(1, b.cells.length), gap = 36, cw = (contentW - gap * (n - 1)) / n, size = 9.5, lead = 12.5;
      const wrapped = b.cells.map(c => wrap(c, size, cw, false));
      const h = 44 + Math.max(...wrapped.map(l => l.length)) * lead + 8;
      ensure(h); y += 8;
      wrapped.forEach((lines, ci) => {
        const x = PAGE.margin + ci * (cw + gap);
        page.drawLine({ start: { x, y: PAGE.h - y - 34 }, end: { x: x + cw, y: PAGE.h - y - 34 }, thickness: 0.7, color: black });
        lines.forEach((ln, li) => drawLine(ln, x, y + 38 + li * lead, size, black, 'left', cw));
        if (b.sign?.[ci]) inPlace.push({ type: b.sign[ci], page: pdf.getPageCount(), x: r4(x / PAGE.w), y: r4((y + 2) / PAGE.h), width: r4((b.sign[ci] === 'date' ? Math.min(cw, 110) : cw) / PAGE.w), height: r4(31 / PAGE.h) });
      });
      y += h - 8; continue;
    }
    const st = STYLE[b.type] || STYLE.p;
    const indent = b.type === 'li' ? 18 + (b.depth || 0) * 14 : 0;
    const lines = wrap(b.runs, st.size, contentW - indent, st.bold);
    y += st.before;
    // keep headings with at least their first following lines
    ensure(st.lead * (st.bold && b.type !== 'h1' ? Math.min(lines.length + 2, 3) : Math.min(lines.length, 2)));
    const color = st.gray ? gray : black;
    for (let k = 0; k < lines.length; k++) {
      ensure(st.lead);
      if (k === 0 && b.type === 'li') page.drawText(b.ordered ? `${b.n}.` : '•', { x: PAGE.margin + indent - 14, y: PAGE.h - y - st.size * 0.82, size: st.size, font: fonts.r, color });
      drawLine(lines[k], PAGE.margin + indent, y, st.size, color, st.align || 'left', contentW - indent);
      y += st.lead;
    }
    y += st.after;
  }
  if (!bodyPages) newPage(); // empty document still gets a body page

  if (inPlace.length && signers.length === 1) {
    const bytes = await pdf.save({ useObjectStreams: false });
    return { bytes, pageCount: pdf.getPageCount(), bodyPages, fields: inPlace.map(f => ({ signer: signers[0].ref, ...f })) };
  }

  if (!signaturePage) { // a copy to file or post, not one to sign here
    const bytes = await pdf.save({ useObjectStreams: false });
    return { bytes, pageCount: pdf.getPageCount(), bodyPages, fields: [] };
  }

  // ---------- Signatures page(s) ----------
  const L = SIG_LAYOUT, fields = [];
  const list = signers.length ? signers : [];
  const chunks = []; for (let i = 0; i < Math.max(list.length, 1); i += L.perPage) chunks.push(list.slice(i, i + L.perPage));
  chunks.forEach((chunk, pi) => {
    const sp = pdf.addPage([PAGE.w, PAGE.h]); const pageNo = pdf.getPageCount();
    const text = (s, x, yTop, size, font = fonts.r, color = black) => sp.drawText(clean(String(s)), { x, y: PAGE.h - yTop - size * 0.82, size, font, color });
    const center = (s, yTop, size, font) => { const t = clean(String(s)); text(t, (PAGE.w - font.widthOfTextAtSize(t, size)) / 2, yTop, size, font); };
    center('Signatures', PAGE.margin, 20, fonts.b);
    const sub = clean(String(title)); const subW = fonts.r.widthOfTextAtSize(sub, 10.5);
    text(subW > contentW ? sub.slice(0, 80) : sub, (PAGE.w - Math.min(subW, contentW)) / 2, PAGE.margin + 28, 10.5, fonts.r, gray);
    text(pi === 0 ? 'By signing below, each person below agrees to the document in the preceding pages.' : 'Signatures, continued.', PAGE.margin, PAGE.margin + 62, 10, fonts.i, gray);
    chunk.forEach((s, ri) => {
      const T = L.top + ri * L.rowH;
      text(`${s.role || 'Signer'}: ${s.name || ''}`, PAGE.margin, T, 11, fonts.b);
      // signature line + caption
      sp.drawLine({ start: { x: L.sig.x, y: PAGE.h - (T + L.sig.dy + L.sig.h) }, end: { x: L.sig.x + L.sig.w, y: PAGE.h - (T + L.sig.dy + L.sig.h) }, thickness: 0.7, color: black });
      text('Signature', L.sig.x, T + L.sig.dy + L.sig.h + 3, 8, fonts.r, gray);
      sp.drawLine({ start: { x: L.name.x, y: PAGE.h - (T + L.name.dy + L.name.h) }, end: { x: L.name.x + L.name.w, y: PAGE.h - (T + L.name.dy + L.name.h) }, thickness: 0.7, color: black });
      text('Name', L.name.x, T + L.name.dy + L.name.h + 3, 8, fonts.r, gray);
      sp.drawLine({ start: { x: L.date.x, y: PAGE.h - (T + L.date.dy + L.date.h) }, end: { x: L.date.x + L.date.w, y: PAGE.h - (T + L.date.dy + L.date.h) }, thickness: 0.7, color: black });
      text('Date', L.date.x, T + L.date.dy + L.date.h + 3, 8, fonts.r, gray);
      const f = (type, box) => ({ signer: s.ref, type, page: pageNo, x: r4(box.x / PAGE.w), y: r4((T + box.dy) / PAGE.h), width: r4(box.w / PAGE.w), height: r4(box.h / PAGE.h) });
      fields.push(f('signature', L.sig), f('name', L.name), f('date', L.date));
    });
  });

  const bytes = await pdf.save({ useObjectStreams: false });
  return { bytes, pageCount: pdf.getPageCount(), bodyPages, fields };
}
