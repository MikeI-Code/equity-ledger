// Sending an uploaded PDF for signature: the signers and the boxes a person placed on its pages -> the envelope request
// the signing bridge takes. Pure (no DOM, no network); the screen is placeSignUi.js.
export const BOXES = { signature: { label: 'Signature', width: 0.3, height: 0.05 }, date: { label: 'Date', width: 0.18, height: 0.03 }, name: { label: 'Printed name', width: 0.26, height: 0.03 }, initials: { label: 'Initials', width: 0.1, height: 0.04 } };
export const MAX_SIGN_BYTES = 20 * 1024 * 1024; // SignuDoc's limit
const round = (n) => Math.round(n * 10000) / 10000;
const between = (n, max) => Math.min(Math.max(0, n), Math.max(0, max));

// A box centred on a click (cx, cy are fractions of the page from its top left), kept inside the page.
export function placeBox(type, signer, page, cx, cy) {
  const { width, height } = BOXES[type];
  return { type, signer, page, width, height, x: round(between(cx - width / 2, 1 - width)), y: round(between(cy - height / 2, 1 - height)) };
}
export const moveBox = (b, x, y) => ({ ...b, x: round(between(x, 1 - b.width)), y: round(between(y, 1 - b.height)) });

// What still has to be fixed before sending, in plain words; '' when it is ready.
export function signProblem({ signers, boxes }) {
  if (!signers.length) return 'Add at least one signer.';
  const seen = new Set();
  for (const s of signers) {
    if (!s.name.trim()) return 'Enter a name for every signer.';
    const email = s.email.trim().toLowerCase();
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return `Enter an email address for ${s.name.trim()}.`;
    if (seen.has(email)) return `${email} is listed twice. Each signer needs their own email address.`;
    seen.add(email);
  }
  const missing = signers.find((s) => !boxes.some((b) => b.signer === s.ref && b.type === 'signature'));
  return missing ? `Place a signature box for ${missing.name.trim()}.` : '';
}
// Everyone may sign in any order (one shared step). The key changes with the file, signers, boxes or delivery, so a
// retry is the same envelope and an edited request is a new one.
export function uploadEnvelope({ docId, sha256 = '', title, signers, boxes, delivery = 'email', expiresInDays = 14 }) {
  const problem = signProblem({ signers, boxes }); if (problem) throw new Error(problem);
  const request = {
    title: String(title || 'Document').trim().slice(0, 200),
    signers: signers.map((s) => ({ ref: s.ref, name: s.name.trim(), email: s.email.trim(), step: 1 })),
    fields: boxes.map(({ signer, type, page, x, y, width, height }) => ({ signer, type, page, x, y, width, height })),
    metadata: { source: 'equity-ledger', kind: 'upload', docId, recordId: docId },
    send: { expiresInDays, permittedUseConfirmed: true, ...(delivery === 'embedded' ? { delivery: 'embedded' } : {}) },
  };
  let h = 0x811c9dc5; for (const c of sha256 + JSON.stringify(request)) h = Math.imul(h ^ c.charCodeAt(0), 0x01000193) >>> 0;
  return { request, idempotencyKey: `el-upload-${docId}-${h.toString(36)}` };
}
