// The "Send for signature" screen for an uploaded PDF: list the signers, click where each one signs, send.
// Box positions are fractions of the page, which is what SignuDoc takes, so the zoom does not matter.
import { openPdf } from './ocr.js';
import { openDrawer, closeOverlays, toast } from './ui.js';
import { BOXES, MAX_SIGN_BYTES, placeBox, moveBox, signProblem, uploadEnvelope } from './uploadSign.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const COLORS = ['#2563eb', '#b45309', '#15803d', '#be185d', '#7c3aed', '#0e7490'];

// doc = {id, filename, sha256}; people = [{name, email}] offered as suggestions; send({request, idempotencyKey, bytes}) does the call.
export async function openPlaceSign({ doc, bytes, people = [], send }) {
  const layer = openDrawer({ title: `Send for signature: ${doc.filename}`, wide: true, sticky: true });
  const body = layer.querySelector('.overlay-body');
  body.innerHTML = '<p class="muted" role="status">Opening the document…</p>';
  let pdf;
  try {
    if (bytes.length > MAX_SIGN_BYTES) throw new Error('Only files up to 20 MB can be sent for signature.');
    pdf = await openPdf(bytes);
  } catch (e) { body.innerHTML = `<p class="error" role="alert">${esc(/password/i.test(e?.message || '') ? 'This PDF is protected with a password. Save a copy without one and upload that.' : e?.message || 'This PDF could not be opened.')}</p>`; return; }
  layer._dismiss = () => pdf.destroy();
  let n = 0; const signer = (name = '', email = '') => ({ ref: 'signer-' + (++n), name, email });
  const S = { signers: [signer()], boxes: [], who: 'signer-1', type: 'signature', page: pdf.numPages, sending: false };
  body.innerHTML = `<div class="ps">
    <form class="stack ps-side" data-ps-form novalidate>
      <h3>1. Who signs</h3><div data-ps-signers></div><datalist id="ps-people">${people.map(p => `<option value="${esc(p.name)}">${esc(p.email)}</option>`).join('')}</datalist>
      <button type="button" class="btn small" data-ps="add">Add another signer</button>
      <h3>2. Click the page where they sign</h3>
      <label>Placing a box for<select data-ps-who></select></label>
      <label>Kind of box<select data-ps-type>${Object.entries(BOXES).map(([k, b]) => `<option value="${k}">${b.label}</option>`).join('')}</select></label>
      <p class="muted">Drag a box to move it, or use the arrow keys. Delete removes it. <button type="button" class="btn small" data-ps="center">Place in the middle</button></p>
      <h3>3. Send</h3>
      <label>Title<input name="title" maxlength="200" value="${esc(doc.filename.replace(/\.pdf$/i, ''))}"></label>
      <label>How they sign<select name="delivery"><option value="email">Email each signer a link</option><option value="embedded">On this screen, with me</option></select></label>
      <p class="muted">With an emailed link, each signer also gets a one-time code by email and must enter it before the document opens. Signing on this screen asks for no code.</p>
      <p class="error" role="alert" data-ps-error></p>
      <button class="btn primary">Send for signature</button>
    </form>
    <div class="ps-doc"><div class="row between"><button type="button" class="btn small" data-ps="prev">Previous page</button><span data-ps-count role="status"></span><button type="button" class="btn small" data-ps="next">Next page</button></div>
      <div class="ps-page" data-ps-page><canvas></canvas><div data-ps-boxes></div></div></div></div>`;
  const $ = (q) => body.querySelector(q), page = $('[data-ps-page]');
  const color = (ref) => COLORS[Math.max(0, S.signers.findIndex(s => s.ref === ref)) % COLORS.length];
  const nameOf = (s) => s.name.trim() || `Signer ${S.signers.indexOf(s) + 1}`;
  const paintWho = () => { $('[data-ps-who]').innerHTML = S.signers.map(s => `<option value="${esc(s.ref)}"${s.ref === S.who ? ' selected' : ''}>${esc(nameOf(s))}</option>`).join(''); };
  const paintSigners = () => {
    $('[data-ps-signers]').innerHTML = S.signers.map((s, i) => `<fieldset class="ps-signer" style="border-left-color:${color(s.ref)}"><legend class="sr">Signer ${i + 1}</legend><label>Name<input data-ps-in="name" data-ref="${esc(s.ref)}" list="ps-people" autocomplete="off" value="${esc(s.name)}"></label><label>Email<input data-ps-in="email" data-ref="${esc(s.ref)}" type="email" autocomplete="off" value="${esc(s.email)}"></label>${S.signers.length > 1 ? `<button type="button" class="btn small ghost" data-ps="remove" data-ref="${esc(s.ref)}">Remove</button>` : ''}</fieldset>`).join('');
    paintWho();
  };
  const paintBoxes = (focus = -1) => {
    $('[data-ps-boxes]').innerHTML = S.boxes.map((b, i) => b.page !== S.page ? '' : `<button type="button" class="ps-box" data-box="${i}" style="left:${b.x * 100}%;top:${b.y * 100}%;width:${b.width * 100}%;height:${b.height * 100}%;--c:${color(b.signer)}" aria-label="${esc(`${BOXES[b.type].label} box for ${nameOf(S.signers.find(s => s.ref === b.signer))}. Arrow keys move it, Delete removes it.`)}">${esc(BOXES[b.type].label)}<span>${esc(nameOf(S.signers.find(s => s.ref === b.signer)))}</span></button>`).join('');
    $('[data-ps-count]').textContent = `Page ${S.page} of ${pdf.numPages}, ${S.boxes.length} box${S.boxes.length === 1 ? '' : 'es'} placed`;
    if (focus >= 0) $(`[data-box="${focus}"]`)?.focus();
  };
  let drawing = null;
  const drawPage = async () => {
    $('[data-ps="prev"]').disabled = S.page <= 1; $('[data-ps="next"]').disabled = S.page >= pdf.numPages; paintBoxes();
    drawing?.cancel(); const want = S.page, p = await pdf.getPage(want); if (want !== S.page) return;
    const base = p.getViewport({ scale: 1 }), viewport = p.getViewport({ scale: 1400 / Math.max(base.width, 1) }), canvas = page.querySelector('canvas');
    canvas.width = Math.ceil(viewport.width); canvas.height = Math.ceil(viewport.height);
    drawing = p.render({ canvas, canvasContext: canvas.getContext('2d'), viewport });
    try { await drawing.promise; } catch (e) { if (e?.name !== 'RenderingCancelledException') $('[data-ps-error]').textContent = 'This page could not be shown.'; }
  };
  const add = (cx, cy) => { S.boxes.push(placeBox(S.type, S.who, S.page, cx, cy)); $('[data-ps-error]').textContent = ''; paintBoxes(S.boxes.length - 1); };
  let drag = null;
  page.addEventListener('pointerdown', (ev) => {
    const r = page.getBoundingClientRect(), el = ev.target.closest('[data-box]');
    if (!el) { add((ev.clientX - r.left) / r.width, (ev.clientY - r.top) / r.height); ev.preventDefault(); return; }
    const i = +el.dataset.box; drag = { i, el, r, dx: (ev.clientX - r.left) / r.width - S.boxes[i].x, dy: (ev.clientY - r.top) / r.height - S.boxes[i].y }; el.setPointerCapture(ev.pointerId);
  });
  page.addEventListener('pointermove', (ev) => {
    if (!drag) return; const { i, el, r } = drag;
    S.boxes[i] = moveBox(S.boxes[i], (ev.clientX - r.left) / r.width - drag.dx, (ev.clientY - r.top) / r.height - drag.dy);
    el.style.left = S.boxes[i].x * 100 + '%'; el.style.top = S.boxes[i].y * 100 + '%';
  });
  for (const t of ['pointerup', 'pointercancel']) page.addEventListener(t, () => { drag = null; });
  page.addEventListener('keydown', (ev) => {
    const el = ev.target.closest('[data-box]'); if (!el) return; const i = +el.dataset.box, b = S.boxes[i], step = ev.shiftKey ? 0.05 : 0.01;
    if (ev.key === 'Delete' || ev.key === 'Backspace') { S.boxes.splice(i, 1); paintBoxes(); }
    else { const d = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[ev.key]; if (!d) return; S.boxes[i] = moveBox(b, b.x + d[0], b.y + d[1]); paintBoxes(i); }
    ev.preventDefault();
  });
  body.addEventListener('input', (ev) => {
    const f = ev.target.dataset.psIn; if (!f) return; const s = S.signers.find(x => x.ref === ev.target.dataset.ref); s[f] = ev.target.value;
    if (f === 'name') { const p = people.find(x => x.name === s.name); if (p?.email && !s.email) { s.email = p.email; $(`[data-ps-in="email"][data-ref="${s.ref}"]`).value = p.email; } paintWho(); paintBoxes(); }
  });
  body.addEventListener('change', (ev) => { if (ev.target.matches('[data-ps-who]')) S.who = ev.target.value; else if (ev.target.matches('[data-ps-type]')) S.type = ev.target.value; });
  body.addEventListener('click', (ev) => {
    const b = ev.target.closest('[data-ps]'); if (!b) return; const act = b.dataset.ps;
    if (act === 'add') { const s = signer(); S.signers.push(s); S.who = s.ref; paintSigners(); $(`[data-ps-in="name"][data-ref="${s.ref}"]`).focus(); }
    else if (act === 'remove') { S.signers = S.signers.filter(s => s.ref !== b.dataset.ref); S.boxes = S.boxes.filter(x => x.signer !== b.dataset.ref); if (S.who === b.dataset.ref) S.who = S.signers[0].ref; paintSigners(); paintBoxes(); }
    else if (act === 'center') add(0.5, 0.5);
    else { S.page += act === 'next' ? 1 : -1; drawPage(); }
  });
  $('[data-ps-form]').addEventListener('submit', async (ev) => {
    ev.preventDefault(); ev.stopPropagation(); if (S.sending) return;
    const f = ev.target, err = $('[data-ps-error]'), btn = f.querySelector('.btn.primary');
    err.textContent = signProblem(S); if (err.textContent) return;
    S.sending = true; btn.disabled = true; btn.textContent = 'Sending…';
    try {
      await send({ bytes, ...uploadEnvelope({ docId: doc.id, sha256: doc.sha256, title: f.elements.title.value, signers: S.signers, boxes: S.boxes, delivery: f.elements.delivery.value }) });
      closeOverlays(); toast(`Sent "${f.elements.title.value}" for signature.`);
    } catch (e) { err.textContent = 'Not sent: ' + (e?.message || 'something went wrong.'); }
    finally { S.sending = false; btn.disabled = false; btn.textContent = 'Send for signature'; }
  });
  paintSigners(); await drawPage(); $('[data-ps-in="name"]').focus();
}
