// Sensitive values in imported documents. Pure and browser-safe. The employer identification number (EIN) is
// masked by default in the UI, left out of holder portal snapshots, and left out of data exports unless the person
// explicitly chooses to include it. Nothing in the document import ever writes a value to a log.

export const SENSITIVE_FIELDS = new Set(['ein']);
export const isSensitiveField = (name) => SENSITIVE_FIELDS.has(name);

const EIN_ANY = /(?<![0-9])\d{2}\s?[-–—]\s?\d{7}(?![0-9])/g;

// "12-3456789" -> "••-•••6789". Anything that is not a 9-digit EIN is masked entirely.
export function maskEin(value) {
  const digits = String(value ?? '').replace(/\D/g, '');
  if (digits.length !== 9) return value ? '•'.repeat(Math.min(String(value).length, 12)) : '';
  return '••-•••' + digits.slice(5);
}
export const maskValue = (name, value) => isSensitiveField(name) ? maskEin(value) : value;

// Masks every EIN-shaped token in free text (a snippet, a message).
export const maskEinsInText = (s) => String(s ?? '').replace(EIN_ANY, (m) => maskEin(m));

// Replaces EIN-shaped strings anywhere in a JSON-like value (used on holder portal snapshots as a last guard).
export function scrubEins(v) {
  if (typeof v === 'string') return maskEinsInText(v);
  if (Array.isArray(v)) return v.map(scrubEins);
  if (v && typeof v === 'object') { const o = {}; for (const [k, x] of Object.entries(v)) o[k] = scrubEins(x); return o; }
  return v;
}

// A copy of the company data safe to export: the company EIN is dropped unless includeSensitive is true.
export function exportableData(data, { includeSensitive = false } = {}) {
  const copy = JSON.parse(JSON.stringify(data));
  if (!includeSensitive && copy.company) delete copy.company.ein;
  return copy;
}
