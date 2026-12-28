// Document import, part 1: recognise what an uploaded document is, then read its key fields. Everything here is
// pure (text in, data out) and runs in the browser and under node tests.
//
//   classifyDocument(text)        -> { type, confidence, signals }      from reliable phrases only
//   extractFields(type, text)     -> { fields, warnings }
//   analyzeDocument(text, type?)  -> { text, type, confidence, signals, fields, warnings }
//
// fields is { name: { value, snippet, confidence } }. The snippet is the exact source text the value came from
// (a substring of normalizeOcrText(text)), so the UI can show where each value was found. Confidence is 0 to 1;
// anything under LOW_CONFIDENCE is highlighted for review. Nothing is guessed: a value that is not found is
// absent, and the extractor adds a warning instead.
import { parseCharter } from './model.js';
import { normalizeOcrText } from './ocrText.js';

export const LOW_CONFIDENCE = 0.7;

export const DOC_TYPES = {
  ein_notice: 'IRS EIN assignment notice (CP 575)',
  ein_verification: 'IRS EIN verification letter (147C)',
  agent_designation: 'Registered agent designation or change',
  charter: 'Certificate of incorporation',
  charter_amendment: 'Certificate of amendment or restated certificate',
  franchise_tax: 'Delaware annual franchise tax report or notice',
  bylaws: 'Bylaws',
  written_consent: 'Board or stockholder written consent',
  stock_purchase: 'Restricted or founder stock purchase agreement',
  election_83b: 'Section 83(b) election',
  safe: 'YC post-money SAFE',
  fast_agreement: 'FAST advisor agreement (Founder Advisor Standard Template)',
  ss4: 'Form SS-4 (application for an EIN)',
  form_8821: 'Form 8821 (tax information authorization)',
  incorporator_consent: 'Action by written consent of the sole incorporator',
  secretary_certificate: 'Certificate of the secretary',
  ciiaa: 'Confidential information and invention assignment agreement',
  indemnification: 'Indemnification agreement',
  escrow_instructions: 'Joint escrow instructions',
  stock_assignment: 'Stock assignment separate from certificate',
  stock_certificate: 'Stock certificate',
  proof_83b: 'Proof of 83(b) election filing',
  annual_report: 'State annual report or statement of information',
  good_standing: 'Certificate of good standing or status',
  unknown: 'Unrecognised document',
};
export const TYPE_IDS = Object.keys(DOC_TYPES);

// ---------------------------------------------------------------------------------------------- helpers
const MON = 'January|February|March|April|May|June|July|August|September|October|November|December|Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sept|Sep|Oct|Nov|Dec';
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const ORD = ['first', 'second', 'third', 'fourth', 'fifth', 'sixth', 'seventh', 'eighth', 'ninth', 'tenth', 'eleventh', 'twelfth', 'thirteenth', 'fourteenth', 'fifteenth', 'sixteenth', 'seventeenth', 'eighteenth', 'nineteenth', 'twentieth', 'twenty-first', 'twenty-second', 'twenty-third', 'twenty-fourth', 'twenty-fifth', 'twenty-sixth', 'twenty-seventh', 'twenty-eighth', 'twenty-ninth', 'thirtieth', 'thirty-first'];
const ORD_SRC = ORD.join('|');
// every date shape the supported documents use
const DATE_SRC = `(?:(?:${MON})\\.?\\s+\\d{1,2}(?:st|nd|rd|th)?,?\\s+\\d{4}|\\d{1,2}(?:st|nd|rd|th)?\\s+(?:day\\s+of\\s+)?(?:${MON}),?\\s+(?:A\\.D\\.\\s+)?\\d{4}|(?:${ORD_SRC})\\s+day\\s+of\\s+(?:${MON}),?\\s+(?:A\\.D\\.\\s+)?\\d{4}|\\d{1,2}[/-]\\d{1,2}[/-]\\d{2,4}|\\d{4}-\\d{2}-\\d{2})`;
const iso = (y, m, d) => {
  y = +y; m = +m; d = +d;
  if (!(y >= 1900 && y <= 2100 && m >= 1 && m <= 12 && d >= 1 && d <= 31)) return '';
  const t = new Date(Date.UTC(y, m - 1, d));
  return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d ? `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}` : '';
};
// -> 'YYYY-MM-DD' or ''. Numeric dates are read month first (US), as on every document handled here.
export function parseDate(s) {
  s = String(s || '').trim();
  let m;
  if ((m = s.match(/^(\d{4})-(\d{2})-(\d{2})$/))) return iso(m[1], m[2], m[3]);
  if ((m = s.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{2,4})$/))) return iso(m[3].length === 2 ? 2000 + +m[3] : m[3], m[1], m[2]);
  if ((m = s.match(new RegExp(`^(${MON})\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?,?\\s+(\\d{4})$`, 'i')))) return iso(m[3], MONTHS.indexOf(m[1].slice(0, 3).toLowerCase()) + 1, m[2]);
  if ((m = s.match(new RegExp(`^(\\d{1,2})(?:st|nd|rd|th)?\\s+(?:day\\s+of\\s+)?(${MON}),?\\s+(?:A\\.D\\.\\s+)?(\\d{4})$`, 'i')))) return iso(m[3], MONTHS.indexOf(m[2].slice(0, 3).toLowerCase()) + 1, m[1]);
  if ((m = s.match(new RegExp(`^(${ORD_SRC})\\s+day\\s+of\\s+(${MON}),?\\s+(?:A\\.D\\.\\s+)?(\\d{4})$`, 'i')))) return iso(m[3], MONTHS.indexOf(m[2].slice(0, 3).toLowerCase()) + 1, ORD.indexOf(m[1].toLowerCase()) + 1);
  return '';
}
// every date written in a piece of text, as 'YYYY-MM-DD' (used to check a date another reader gives against its quote)
export function datesIn(text) {
  const out = new Set(); const t = String(text || '');
  for (const m of t.matchAll(new RegExp(DATE_SRC, 'gi'))) { const d = parseDate(m[0]); if (d) out.add(d); }
  for (const m of t.matchAll(/(?<![0-9])(\d{4}-\d{2}-\d{2}|\d{1,2}[/-]\d{1,2}[/-]\d{2,4})(?![0-9])/g)) { const d = parseDate(m[1]); if (d) out.add(d); }
  return [...out];
}
const NUMWORDS = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12 };
const NUMTOK = '(?:[A-Za-z]+(?:-[A-Za-z]+)?\\s*\\(\\d{1,3}\\)|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|\\d{1,3})';
// "three (3)" -> 3, "48" -> 48, "forty-eight (48)" is read through its brackets.
const intOf = (s) => { const p = String(s).match(/\((\d{1,3})\)/); if (p) return +p[1]; const w = String(s).trim().toLowerCase(); return NUMWORDS[w] ?? (/^\d+$/.test(w) ? +w : NaN); };
const toNum = (s) => Number(String(s).replace(/[$,\s]/g, ''));
const clip = (s) => { s = String(s).replace(/^\s+|\s+$/g, ''); return s.length > 260 ? s.slice(0, 260) : s; };
// a person's name: capitalised words, stopping at a label that follows it when the text has lost its line breaks ("Maren Holt Dated: ...")
const NAME = "[A-Z][A-Za-z.'’-]+(?: (?!(?:Dated|Date|Type|Tax|Taxpayer|RESOLVED|FURTHER|Address|Reason|Status|Mailed|Tracking|Closing|Effective|Form|Section|Sender|Appointee|Name|Title|Signature|By|Its|Witness|Email)\\b)[A-Z][A-Za-z.'’-]+){0,3}";
// the leading capitalized words of a captured string, at most four: a person or entity name
const pn = (s) => { const out = []; for (const w of String(s || '').trim().split(/\s+/)) { if (!/^[A-Z]/.test(w)) break; out.push(w); if (out.length === 4) break; } return out.join(' ').replace(/,$/, ''); };
const STOP_NAME = /^(?:The|This|Corporation|Company|Board|Stockholders?|Purchaser|Investor|Section|Article|Schedule)\b/;
const esc = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export const STATES = { AL: 'Alabama', AK: 'Alaska', AZ: 'Arizona', AR: 'Arkansas', CA: 'California', CO: 'Colorado', CT: 'Connecticut', DE: 'Delaware', FL: 'Florida', GA: 'Georgia', HI: 'Hawaii', ID: 'Idaho', IL: 'Illinois', IN: 'Indiana', IA: 'Iowa', KS: 'Kansas', KY: 'Kentucky', LA: 'Louisiana', ME: 'Maine', MD: 'Maryland', MA: 'Massachusetts', MI: 'Michigan', MN: 'Minnesota', MS: 'Mississippi', MO: 'Missouri', MT: 'Montana', NE: 'Nebraska', NV: 'Nevada', NH: 'New Hampshire', NJ: 'New Jersey', NM: 'New Mexico', NY: 'New York', NC: 'North Carolina', ND: 'North Dakota', OH: 'Ohio', OK: 'Oklahoma', OR: 'Oregon', PA: 'Pennsylvania', RI: 'Rhode Island', SC: 'South Carolina', SD: 'South Dakota', TN: 'Tennessee', TX: 'Texas', UT: 'Utah', VT: 'Vermont', VA: 'Virginia', WA: 'Washington', WV: 'West Virginia', WI: 'Wisconsin', WY: 'Wyoming', DC: 'District of Columbia' };
// What states call the agent that receives legal papers: "registered agent" (most), "resident agent" (Nevada,
// Maryland, Michigan), "statutory agent" (Arizona, Ohio), "agent for service of process" (California).
const AGENT_SRC = '(?:registered|resident|statutory) agent|agent for service of process';
const OFFICE_SRC = '(?:registered|resident|statutory) office';
const STATE_NAMES_SRC = Object.values(STATES).sort((a, b) => b.length - a.length).join('|');
// a state named in a document ("State of Delaware", "STATE OF NEVADA", "California Secretary of State") -> 'Delaware'
const STATE_RE = new RegExp(`(?:State of|Commonwealth of) (${STATE_NAMES_SRC})\\b|\\b(${STATE_NAMES_SRC}) (?:Secretary of State|Division of Corporations|Department of State)\\b`, 'i');
const stateName = (s) => Object.values(STATES).find((n) => n.toLowerCase() === String(s || '').toLowerCase()) || '';
const ENTITY_SUFFIX = '(?:Incorporated|Inc|Corporation|Corp|L\\.L\\.C|LLC|Company|Co|Ltd|P\\.B\\.C|PBC)\\.?';

// Collects fields. add(name, value, source, confidence): source is a RegExp match or the snippet text itself.
function collector() {
  const fields = {}, warnings = [];
  const add = (name, value, src, confidence = 0.9) => {
    if (value == null || value === '' || (typeof value === 'number' && !Number.isFinite(value))) return false;
    if (name in fields) return false; // the first (most specific) pattern wins
    fields[name] = { value, snippet: clip(Array.isArray(src) ? src[0] : src), confidence };
    return true;
  };
  return { fields, warnings, add, warn: (m) => warnings.push(m) };
}
// the first pattern that matches, as [match, confidence]
const first = (t, pats) => { for (const [re, conf = 0.9] of pats) { const m = t.match(re); if (m) return [m, conf]; } return null; };

// ---------------------------------------------------------------------------------------------- classifier
// [pattern, weight]. A type needs `min` points to be chosen; the best score wins. These are the phrases that
// appear in the real forms and are unlikely anywhere else; a weak mention (a charter that names its registered
// agent) cannot reach a threshold on its own.
// A consent names whose it is in its heading. A board's first action also mentions the incorporator's consent, attached to it.
const BOARD_CONSENT_HEADING = /^(?:(?!incorporator)[\s\S]){0,250}written consent(?:(?!incorporator)[\s\S]){0,100}of the board of directors/i;
const SIGNALS = {
  ein_notice: { min: 6, list: [[/\bCP\s?575\b/i, 4], [/Notice of New Employer Identification Number Assigned/i, 4], [/We assigned you an Employer Identification Number/i, 4], [/Thank you for applying for an Employer Identification Number/i, 3], [/Internal Revenue Service/i, 1], [/Department of the Treasury/i, 1], [/\bForm SS-4\b/i, 1], [/Employer Identification Number/i, 1]] },
  ein_verification: { min: 6, list: [[/\b147\s?C\b/i, 4], [/(?:EIN|Employer Identification Number) verification/i, 3], [/verif(?:y|ication of|ies) (?:your |the )?(?:EIN|employer identification number)/i, 3], [/Internal Revenue Service/i, 1], [/Department of the Treasury/i, 1], [/Employer Identification Number/i, 1]] },
  agent_designation: { min: 5, list: [[new RegExp(`(?:change of|designation of|appointment of|statement of change of|resignation of) (?:the )?(?:(?:registered|resident|statutory) (?:office and\\/or )?agent|agent for service of process)`, 'i'), 4], [new RegExp(`certificate of change of (?:location of )?(?:${OFFICE_SRC}|${AGENT_SRC})`, 'i'), 4], [new RegExp(`(?:hereby )?(?:designates|appoints) [^.]{2,120}? as (?:its |the |their )?(?:new )?(?:${AGENT_SRC})`, 'i'), 3], [new RegExp(`new (?:${AGENT_SRC})`, 'i'), 2], [new RegExp(AGENT_SRC, 'i'), 1], [/effective (?:date|as of|on)/i, 1], [/annual (?:report|list)|statement of information|biennial (?:report|statement)/i, -4], [/certificate of (?:good standing|status|existence)/i, -4]] },
  charter: { min: 6, list: [[/certificate of incorporation/i, 3], [/name of (?:this|the) corporation is/i, 3], [/authorized to issue/i, 1], [/General Corporation Law/i, 1], [/\bincorporator/i, 1], [/par value/i, 1], [/certificate of amendment/i, -6], [/amended and restated/i, -6], [/annual franchise tax/i, -4]] },
  charter_amendment: { min: 6, list: [[/certificate of amendment/i, 5], [/amended and restated certificate of incorporation/i, 5], [/hereby amended|is amended to read|amended (?:by|to) (?:replacing|striking|restating|read)/i, 2], [/Section 242\b|Sections? 242 and 245/i, 2], [/certificate of incorporation/i, 1]] },
  franchise_tax: { min: 6, list: [[/\bis in good standing\b|certificate of (?:good standing|status|existence)/i, -5], [/statement of information|annual list of officers|biennial (?:report|statement)/i, -4], [/franchise tax/i, 3], [/annual (?:franchise tax )?report/i, 2], [/Division of Corporations/i, 1], [/State of Delaware/i, 1], [/\bFile Number\b/i, 1], [/(?:tax year|year ending|for the year)/i, 1], [/(?:amount|tax|balance) due/i, 1]] },
  bylaws: { min: 6, list: [[/\bBYLAWS OF\b/, 4], [/(?:amended and restated )?bylaws of [A-Z]/i, 3], [/Article [IVX]+\b/, 1], [/number of directors/i, 1], [/fiscal year/i, 1], [/Secretary/, 1], [/(?:Section|Sec\.) \d+\.\d+/, 1], [/certificate of (?:adoption|secretary)|adopted (?:by|as)/i, 1], [/written consent of the (?:board|stockholders)/i, -4], [/stock purchase agreement/i, -4], [/Simple Agreement for Future Equity/i, -4], [/\bconsent in lieu\b/i, -4], [/certif(?:y|ies) that[^.]{0,100}is the (?:registered |record )?(?:holder|owner) of/i, -6]] },
  written_consent: { min: 5, list: [[/(?:unanimous )?written consent (?:in lieu of (?:a |the )?(?:special |annual |organizational )?meeting )?of the (?:board of directors|stockholders|sole stockholder|holders|directors)/i, 4], [/(?:action|actions) (?:taken )?by (?:unanimous )?written consent/i, 3], [/Section 141\(f\)|Section 228\b/i, 2], [/\bRESOLVED\b/, 2], [/\bWHEREAS\b/, 1], [/sole incorporator/i, -3], [BOARD_CONSENT_HEADING, 5], [/(?:stockholder|board|director)s?['’]?s? consent/i, 2]] },
  fast_agreement: { min: 6, list: [[/\bThis Founder Advisor Standard Template\b|FOUNDER ADVISOR STANDARD TEMPLATE \d/i, 6], [/Advisor Commitment/i, 2], [/Advisor Compensation/i, 2], [/Equity Terms/i, 1], [/skala\.io\/fast/i, 2], [/Advisory Services/i, 1]] },
  // a FAST often has its stock purchase agreement in the same file; that file is the FAST
  stock_purchase: { min: 6, list: [[/\bThis Founder Advisor Standard Template\b/i, -12], [/(?:restricted |founder(?:s['’]?)? )?stock purchase agreement/i, 4], [/Repurchase Option|right to repurchase/i, 2], [/\bPurchaser\b/, 1], [/purchase price/i, 1], [/\bvest(?:s|ing|ed)?\b/i, 1], [/\bfounder\b/i, 1], [/Simple Agreement for Future Equity/i, -6]] },
  election_83b: { min: 6, list: [[/83\(b\)/, 4], [/election to include in gross income/i, 3], [/Internal Revenue Code/i, 1], [/taxpayer/i, 1], [/fair market value/i, 1], [/transferred/i, 1]] },
  ss4: { min: 6, list: [[/\bForm\s+SS-4\b/i, 3], [/Application for Employer Identification Number/i, 4], [/Responsible party/i, 2], [/Reason for applying/i, 2], [/Closing month of accounting year/i, 2], [/Type of entity/i, 1]] },
  form_8821: { min: 6, list: [[/Tax Information Authorization/i, 4], [/\bForm\s+8821\b/i, 3], [/\bAppointee\b/i, 1], [/Tax matters/i, 1], [/Taxpayer information/i, 1]] },
  incorporator_consent: { min: 6, list: [[/(?:written consent|action)(?: in lieu of[^.]{0,40})? of (?:the )?sole incorporator/i, 6], [/\bsole incorporator\b/i, 2], [BOARD_CONSENT_HEADING, -6], [/\bRESOLVED\b/, 1], [/elect(?:s|ed)?[^.]{0,60}(?:as )?(?:the )?(?:initial )?directors?/i, 1], [/\bbylaws\b/i, 1]] },
  secretary_certificate: { min: 6, list: [[/Certificate of (?:the )?Secretary|Secretary['’]?s Certificate/i, 4], [/true,? (?:correct )?and complete copy of the bylaws/i, 3], [/(?:I|undersigned),[^.]{2,80}(?:the )?duly (?:elected|appointed)[^.]{0,40}Secretary/i, 3], [/Secretary of [A-Z]/, 1]] },
  ciiaa: { min: 6, list: [[/(?:confidential|proprietary) information(?:,)? (?:and|&) invention(?:s)? assignment/i, 5], [/\bCIIAA\b/, 3], [/Prior Inventions/i, 2], [/work(?:s)? made for hire/i, 1], [/Company (?:Confidential|Proprietary) Information/i, 1]] },
  indemnification: { min: 6, list: [[/Indemnification Agreement/i, 3], [/\bIndemnitee\b/, 3], [/advancement of expenses/i, 2], [/Section 145/, 1], [/to the fullest extent permitted/i, 1], [/\bRESOLVED\b/, -3], [/written consent/i, -4]] },
  escrow_instructions: { min: 6, list: [[/Joint Escrow Instructions/i, 5], [/Escrow Agent/i, 2], [/Stock Assignment Separate from Certificate/i, 1], [/Repurchase Option|right of first refusal/i, 1]] },
  stock_assignment: { min: 6, list: [[/Stock Assignment Separate from Certificate/i, 6], [/Assignment Separate from Certificate/i, 3], [/hereby sells?,? assigns? and transfers? unto/i, 3], [/irrevocably constitute and appoint/i, 1], [/Joint Escrow Instructions/i, -4]] },
  stock_certificate: { min: 6, list: [[/\bCERTIFICATE\s+(?:NO\.?|NUMBER)/i, 2], [/(?:this )?(?:is to )?certif(?:y|ies) that[^.]{0,100}is the (?:registered |record )?(?:holder|owner) of/i, 4], [/transferable (?:only )?on the books of the (?:Corporation|Company)/i, 3], [/Incorporated under the laws of/i, 2], [/fully paid and non-?assessable/i, 2], [/shares? of (?:the )?(?:Common |Preferred )?(?:Capital )?Stock/i, 1], [/Stock Purchase Agreement/i, -4]] },
  proof_83b: { min: 6, list: [[/Certified Mail/i, 2], [/Return Receipt/i, 2], [/United States Postal Service|\bUSPS\b/i, 2], [/Tracking (?:Number|#)/i, 2], [/\b83\(b\)/, 2], [/\bDelivered\b/, 1], [/election to include in gross income/i, -4]] },
  annual_report: { min: 6, list: [[/statement of information/i, 5], [/annual list of (?:officers|managers|directors)/i, 5], [/biennial (?:report|statement)/i, 4], [/\bannual (?:report|statement)\b/i, 3], [new RegExp(AGENT_SRC, 'i'), 1], [/principal (?:executive )?(?:office|place of business)/i, 1], [/\b(?:officers?|directors?|managers?)\b/i, 1], [/Secretary of State/i, 1], [/(?:Entity|File|Document|Registration) (?:Number|No\.?|#)/i, 1], [/franchise tax/i, -3], [/certificate of (?:good standing|status|existence)/i, -4], [/certificate of incorporation/i, -2]] },
  good_standing: { min: 6, list: [[/certificate of (?:good standing|status|existence)/i, 5], [/\bis in good standing\b/i, 3], [/(?:is |was )?duly (?:incorporated|organized|formed)/i, 2], [/legal (?:corporate )?existence|legally exist/i, 1], [/Secretary of State/i, 1], [/(?:do |does )?hereby certify/i, 1], [/certificate of amendment|amended and restated/i, -4], [/name of (?:this|the) corporation is/i, -4]] },
  safe: { min: 7, list: [[/Simple Agreement for Future Equity/i, 4], [/THIS CERTIFIES THAT in exchange for the payment by/i, 4], [/Post-Money Valuation Cap/i, 3], [/Purchase Amount/, 1], [/Discount Rate/i, 1], [/Y Combinator/i, 1]] },
};
export function classifyDocument(text) {
  const t = normalizeOcrText(text);
  const scored = [];
  for (const [type, { min, list }] of Object.entries(SIGNALS)) {
    let score = 0; const signals = [];
    for (const [re, w] of list) { const m = t.match(re); if (m) { score += w; if (w > 0) signals.push(clip(m[0]).slice(0, 80)); } }
    if (score >= min) scored.push({ type, score, min, signals });
  }
  if (!scored.length) return { type: 'unknown', confidence: 0, signals: [] };
  scored.sort((a, b) => (b.score - b.min) - (a.score - a.min) || b.score - a.score);
  const best = scored[0], next = scored[1];
  // How far past the threshold, less a penalty when another type is close behind.
  let confidence = Math.min(0.99, 0.6 + (best.score - best.min) * 0.07 + 0.05 * Math.min(best.signals.length, 4));
  if (next && next.score >= best.score - 1) confidence = Math.min(confidence, 0.6);
  return { type: best.type, confidence: Math.round(confidence * 100) / 100, signals: best.signals };
}

// ---------------------------------------------------------------------------------------------- EIN letters
const EIN_TOKEN = '[0-9OolI]{2}\\s?[-–—]\\s?[0-9OolI]{7}';
const einFix = (tok) => tok.replace(/[Oo]/g, '0').replace(/[lI]/g, '1').replace(/\s/g, '').replace(/[–—]/g, '-');
const FORM_RE = '(1120-?S|1120|1065|1041|990-?EZ|990|941|940)';
function extractEinLetter(t, type) {
  const c = collector();
  const labeled = t.match(new RegExp(`(?:EIN|Employer Identification Number(?: \\(EIN\\))?)[^0-9OolI]{0,18}(${EIN_TOKEN})(?![0-9])`));
  const any = labeled || t.match(new RegExp(`(?<![0-9A-Za-z])(${EIN_TOKEN})(?![0-9])`));
  if (any) {
    const fixed = einFix(any[1]);
    if (/^\d{2}-\d{7}$/.test(fixed)) c.add('ein', fixed, any, (labeled ? 0.97 : 0.6) - (fixed !== any[1].replace(/\s/g, '').replace(/[–—]/g, '-') ? 0.15 : 0));
  }
  if (!c.fields.ein) c.warn('No employer identification number (NN-NNNNNNN) was found.');
  const nm = first(t, [
    [/(?:Legal name|Business name|Entity name|Name of (?:entity|business|corporation)|Name on record)\s*:\s*(.+?)(?=\s+(?:Business address|Mailing address|Address|Trade name|Date|Employer|EIN|Entity type|Tax year|Form|Notice|Letter|Dear|Our|This|Thank|We)\b|\s*$)/i, 0.9],
    [/EIN [0-9OolI -]{9,12} (?:was |has been )?assigned to\s+(.+?)(?:\.|,? on )/i, 0.7],
  ]);
  if (nm) c.add('legalName', nm[0][1].trim().replace(/,$/, ''), nm[0], nm[1]); else c.warn('The legal name was not found.');
  const assigned = t.match(new RegExp(`(?:Date (?:of this notice|EIN (?:was )?assigned|assigned)|Notice date|EIN assigned(?: on)?|assigned (?:to you )?on|EIN Assigned)\\s*:?\\s*(${DATE_SRC})`, 'i'));
  if (assigned && parseDate(assigned[1])) c.add('dateAssigned', parseDate(assigned[1]), assigned, 0.9);
  else if (type === 'ein_notice') c.warn('The date the EIN was assigned was not found.');
  if (type === 'ein_verification') {
    const ld = t.match(new RegExp(`(?:Date of this letter|Letter date|Date)\\s*:\\s*(${DATE_SRC})`, 'i'));
    if (ld && parseDate(ld[1])) c.add('letterDate', parseDate(ld[1]), ld, 0.85);
  }
  const form = first(t, [
    [new RegExp(`(?:Form(?:s)?(?: that)? (?:you )?(?:must |will need to |need to )?file|Forms? to file|Returns? to file|required to file|filing requirement|files?|filing)\\s*:?\\s*(?:a |an |the )?(?:Form\\s*)?${FORM_RE}\\b`, 'i'), 0.9],
    [new RegExp(`\\bForm\\s*${FORM_RE}\\b`, 'i'), 0.6],
  ]);
  if (form) c.add('taxForm', form[0][1].toUpperCase().replace(/^(\d+)-?(S|EZ)$/, '$1-$2'), form[0], form[1]); else c.warn('The tax form that applies was not found.');
  return c;
}

// ---------------------------------------------------------------------------------------------- registered agent
// a street address ending in a state (two letters or spelled out) and a ZIP code
const ADDRESS_SRC = `[0-9][^;]{4,140}?\\b(?:[A-Z]{2}|${STATE_NAMES_SRC})\\s+\\d{5}(?:-\\d{4})?`;
// The agent's name and address, wherever a document states them: an agent change ("hereby changed to X, located at
// ..."), a form ("Registered Agent: X  123 Main St ..."), or a certificate of incorporation ("The registered office ...
// is 123 Main St ..., and the registered agent at that address is X."). Adds agentName and agentAddress to `c`.
function readAgent(c, t, { warn = true } = {}) {
  const nm = first(t, [
    [new RegExp(`(?:hereby )?(?:designates|appoints)\\s+(.{3,80}?)\\s+as (?:its |the |their )?(?:new )?(?:${AGENT_SRC})`, 'i'), 0.92],
    [new RegExp(`(?:${AGENT_SRC})(?: of [^.]{2,60}?)? (?:is|shall be) (?:hereby )?(?:changed|appointed|designated)?\\s*to\\s+(.{3,80}?)(?=\\s*,|\\s+(?:whose|located|with|at)\\b)`, 'i'), 0.9],
    [new RegExp(`(?:new |successor )?(?:${AGENT_SRC})(?: name)?\\s*:\\s*(.{3,80}?)(?=\\s+(?:Address|Registered Office|Resident Office|Street|Effective|Date|Mailing|Physical|Phone|Telephone|Email)\\b|\\s*,\\s*[0-9]|\\s+[0-9]{1,6}\\s)`, 'i'), 0.9],
    [new RegExp(`(?:name of (?:its|the) )?(?:${AGENT_SRC})(?: (?:at|in charge (?:thereof|of)) (?:such|that|this|said) (?:address|office))? (?:is|shall be)\\s+(?!(?:located|changed|hereby|appointed|designated)\\b)(.{3,80}?)(?=\\s*[.;](?:\\s|$)|,\\s*(?:whose|located|at)\\b)`, 'i'), 0.85],
  ]);
  let after = 0;
  if (nm) { c.add('agentName', nm[0][1].trim().replace(/,$/, ''), nm[0], nm[1]); after = nm[0].index + nm[0][0].length - 1; } else if (warn) c.warn('The registered agent name was not found.');
  // only the text just after the name: further on, another party's address (an incorporator's) can follow
  const rest = nm ? t.slice(Math.max(0, after - 1), after + 220) : t;
  const labelled = new RegExp(`(?:located at|whose (?:registered |resident )?(?:office|address) is(?: located at)?|with (?:an?|its) (?:registered |resident )?office at|(?:registered |resident )?(?:office )?address\\s*:|address of (?:the )?(?:registered |resident )?(?:office|agent) is)\\s*(${ADDRESS_SRC})`, 'i');
  const office = new RegExp(`(?:${OFFICE_SRC})(?: (?:of|in) [^.]{2,80}?)? (?:is|shall be)(?: located)?(?: at)?\\s*(${ADDRESS_SRC})`, 'i');
  let ad = rest.match(labelled), conf = 0.9;
  if (!ad && (ad = t.match(office))) conf = 0.88;
  if (!ad && nm && (ad = rest.match(new RegExp(`(${ADDRESS_SRC})`)))) conf = 0.65;
  if (ad) c.add('agentAddress', ad[1].replace(/\s+/g, ' ').trim(), ad, conf); else if (warn) c.warn('The registered agent address was not found.');
}
// the state the document is from: a named state, or else the state in the agent's address
function readState(c, t) {
  const st = t.match(STATE_RE);
  if (st) return c.add('state', stateName(st[1] || st[2]), st, 0.9);
  const ab = c.fields.agentAddress && c.fields.agentAddress.value.match(/\b([A-Z]{2})\s+\d{5}/);
  if (ab && STATES[ab[1]]) return c.add('state', STATES[ab[1]], c.fields.agentAddress.snippet, 0.6);
  return false;
}
function extractAgent(t) {
  const c = collector();
  readAgent(c, t);
  const eff = t.match(new RegExp(`effective(?: date)?(?: of this (?:change|designation|appointment))?(?: is| as of|:|\\s+on)?\\s*:?\\s*(${DATE_SRC})`, 'i'));
  if (eff && parseDate(eff[1])) c.add('effectiveDate', parseDate(eff[1]), eff, 0.9); else c.warn('The effective date was not found.');
  readState(c, t);
  const co = t.match(/(?:Name of (?:the )?(?:Corporation|Company|Entity)|Corporation|Company|Entity)\s*:\s*(.{2,70}?(?:Inc|Corp|Corporation|LLC|Co|Ltd|PBC)\.?)(?=\s|$)/i) || t.match(new RegExp(`(?:${AGENT_SRC}) of\\s+(.{2,70}?(?:Inc|Corp|Corporation|LLC|Co|Ltd|PBC)\\.?)(?=\\s|,)`, 'i'));
  if (co) c.add('company', co[1].trim(), co, 0.8);
  return c;
}

// ---------------------------------------------------------------------------------------------- charter
const CLASS_RE = /([0-9][0-9,]{2,}) shares (?:shall be |are |of which shall be )?(?:designated (?:as )?)?(?:of )?["“]?((?:Series [A-Z0-9-]+ )?(?:Class [A-Z] )?(?:Common|Preferred) Stock)["”]?/gi;
function extractCharter(t, type) {
  const c = collector();
  const p = parseCharter(t); // the existing charter reader: name, state, classes, par
  const flat = t.replace(/\s+/g, ' ');
  const nmSnip = flat.match(/name of (?:this|the) corporation is:?\s*["“]?[^.]{0,100}?(?:\.|$)/i);
  if (p.name) c.add('name', p.name, nmSnip || p.name, 0.92); else c.warn('The corporation name was not found.');
  const stSnip = flat.match(/(?:laws of the|General Corporation Law of the|Business Corporation Act of the) State of [A-Z][a-z]+(?: [A-Z][a-z]+)?/) || flat.match(/State of (?:Delaware|Nevada|Wyoming|California|New York|Texas|Florida|Washington|Massachusetts)/);
  if (p.state) c.add('state', p.state, stSnip || p.state, 0.9);
  const snipFor = new Map();
  for (const m of flat.matchAll(CLASS_RE)) { const k = m[2].replace(/\s+Stock$/i, '').replace(/\b\w/g, (x) => x.toUpperCase()).trim().toLowerCase(); if (!snipFor.has(k)) snipFor.set(k, m); }
  const parSnip = flat.match(/par value (?:of )?\$?\s*[0-9]*\.?[0-9]+/i) || flat.match(/\$\s*[0-9]*\.[0-9]+ par value/i);
  p.classes.slice(0, 8).forEach((k, i) => {
    const n = i + 1, m = snipFor.get(k.name.toLowerCase());
    // the matched clause, extended to the end of a "par value of $x" that follows it, so the snippet shows both
    const snippet = m ? flat.slice(m.index, Math.min(flat.length, m.index + m[0].length + 90)).replace(/(par value (?:of )?\$?\s*[0-9]*\.?[0-9]+).*$/i, '$1') : k.name;
    c.add(`class${n}_name`, k.name, snippet, 0.9);
    c.add(`class${n}_kind`, k.kind, snippet, 0.9);
    c.add(`class${n}_authorized`, k.authorized, snippet, 0.9);
    if (k.par != null) c.add(`class${n}_par`, k.par, snippet.match(/par value[^.]*/i) ? snippet : (parSnip || snippet), snippet.match(/par value/i) ? 0.9 : 0.7);
  });
  if (!p.classes.length) c.warn('No share classes with authorized counts were found.');
  const tot = flat.match(/total number of shares[^.]*?is [0-9][0-9,]+/i);
  if (tot) c.add('totalAuthorized', p.totalAuthorized, tot, 0.9);
  if (p.par != null) c.add('par', p.par, parSnip || String(p.par), 0.8);
  // the state filing details (a Delaware certified copy has a cover page ahead of the charter)
  const fd = first(flat, [
    [new RegExp(`\\bFILED\\s+(?:\\d{1,2}:\\d{2}\\s*(?:AM|PM)\\s+)?(${DATE_SRC})`), 0.92],
    [new RegExp(`filed in this office on the (${DATE_SRC})`, 'i'), 0.92],
    [new RegExp(`(?:Date )?Filed\\s*:\\s*(${DATE_SRC})`, 'i'), 0.85],
  ]);
  if (fd && parseDate(fd[0][1])) c.add('filingDate', parseDate(fd[0][1]), fd[0], fd[1]); else c.warn('The state filing date was not found.');
  const fn = flat.match(/File Number\s*:?\s*([0-9]{5,9})\b/i);
  if (fn) c.add('fileNumber', fn[1], fn, 0.92); else c.warn('The state file number was not found.');
  const au = flat.match(/Authentication(?: Number)?\s*[:#]?\s*([0-9]{6,12})\b/i);
  if (au) c.add('authenticationNumber', au[1], au, 0.92);
  const inc = first(flat, [
    [new RegExp(`(?:sole )?incorporator[^.:]{0,40}?(?:is|are as follows):?\\s*(?:Name:?\\s*)?(${NAME})`, 'i'), 0.85],
    [new RegExp(`(${NAME}),?\\s*,?\\s*Sole Incorporator`), 0.88],
    [new RegExp(`Incorporator\\s*:\\s*(?:/s/\\s*)?(${NAME})`), 0.75],
  ]);
  if (inc) {
    const nameVal = pn(inc[0][1].replace(/\s+(?:Mailing|Address|Incorporator|Sole|Name|By|Title|Date)\b.*$/, ''));
    if (nameVal && !STOP_NAME.test(nameVal)) c.add('incorporator', nameVal, inc[0], inc[1]);
  }
  if (type === 'charter') { if (!c.fields.incorporator) c.warn('The sole incorporator was not found.'); }
  readAgent(c, flat, { warn: false });
  if (type === 'charter_amendment') c.add('amendmentKind', /amended and restated/i.test(flat) ? 'restated' : 'amendment', flat.match(/amended and restated[^.]{0,60}|certificate of amendment[^.]{0,60}/i) || 'amendment', 0.9);
  return c;
}

// ---------------------------------------------------------------------------------------------- franchise tax
function extractFranchiseTax(t) {
  const c = collector();
  const yr = first(t, [
    [/Tax Year\s*:?\s*((?:19|20)\d\d)\b/i, 0.93],
    [/(?:for the )?(?:year|period) ending (?:December 31,? |12\/31\/)?((?:19|20)\d\d)\b/i, 0.9],
    [/Annual (?:Franchise Tax )?Report (?:for|of)(?: the (?:year|tax year))? ((?:19|20)\d\d)\b/i, 0.85],
  ]);
  if (yr) c.add('taxYear', +yr[0][1], yr[0], yr[1]); else c.warn('The tax year was not found.');
  const amt = first(t, [
    [/(?:Total (?:Franchise )?Tax Due|Total (?:Amount )?Due|Amount Due|Balance Due|Franchise Tax Due|Total Tax)\s*:?\s*\$\s*([0-9][0-9,]*(?:\.\d{2})?)/i, 0.93],
    [/(?:tax|amount)(?: due)? (?:of|is)\s+\$\s*([0-9][0-9,]*(?:\.\d{2})?)/i, 0.65],
  ]);
  if (amt) c.add('amount', toNum(amt[0][1]), amt[0], amt[1]); else c.warn('The amount due was not found.');
  const due = t.match(new RegExp(`(?:Due Date|Payment Due|due on or before|due by|due on|must be (?:filed|paid)(?: and paid)? (?:on or )?before|Due)\\s*:?\\s*(${DATE_SRC})`, 'i'));
  if (due && parseDate(due[1])) c.add('dueDate', parseDate(due[1]), due, 0.9); else c.warn('The due date was not found.');
  const fn = t.match(/File Number\s*:?\s*([0-9]{5,9})\b/i);
  if (fn) c.add('fileNumber', fn[1], fn, 0.92); else c.warn('The file number was not found.');
  const co = t.match(/(?:Corporation|Company|Entity) Name\s*:\s*(.{2,70}?(?:Inc|Corp|Corporation|LLC|Co|Ltd|PBC)\.?)(?=\s|$)/i);
  if (co) c.add('company', co[1].trim(), co, 0.85);
  return c;
}

// ---------------------------------------------------------------------------------------------- bylaws
const MONTH_END = { january: '01-31', february: '02-28', march: '03-31', april: '04-30', may: '05-31', june: '06-30', july: '07-31', august: '08-31', september: '09-30', october: '10-31', november: '11-30', december: '12-31' };
function extractBylaws(t) {
  const c = collector();
  const nm = t.match(/BYLAWS OF\s+(.{2,80}?(?:Inc|Corp|Corporation|LLC|Co|Ltd|PBC)\.?)(?=[\s,]|$)/i);
  if (nm) c.add('company', nm[1].trim(), nm, 0.85);
  const range = t.match(new RegExp(`not (?:less|fewer) than\\s+(${NUMTOK})\\s+(?:directors\\s+)?(?:nor|and not) more than\\s+(${NUMTOK})`, 'i'));
  const fixed = first(t, [
    [new RegExp(`(?:Board of Directors|Board) (?:shall|will) (?:initially )?consist of\\s+(${NUMTOK})\\s+(?:\\(\\d+\\)\\s+)?(?:directors|members|persons)`, 'i'), 0.92],
    [new RegExp(`(?:authorized )?number of directors(?: constituting the (?:entire )?Board(?: of Directors)?)?\\s+(?:shall be|is) (?:fixed at |set at )?(${NUMTOK})\\b(?!\\s*(?:to|or))`, 'i'), 0.9],
    [new RegExp(`(${NUMTOK})\\s+directors? (?:shall )?constitute the (?:entire )?Board`, 'i'), 0.85],
  ]);
  const byRes = t.match(/(?:number of directors|size of the Board)[^.]{0,160}?(?:fixed|determined|set) (?:from time to time )?(?:by|pursuant to)(?: a)? resolution/i);
  if (range) {
    c.add('boardSizeMode', 'range', range, 0.92);
    c.add('boardMin', intOf(range[1]), range, 0.92); c.add('boardMax', intOf(range[2]), range, 0.92);
  } else if (fixed && !byRes) {
    c.add('boardSizeMode', 'fixed', fixed[0], fixed[1]); c.add('boardSize', intOf(fixed[0][1]), fixed[0], fixed[1]);
  } else if (byRes) {
    c.add('boardSizeMode', 'resolution', byRes, 0.9);
  } else c.warn('The board size, or how it is set, was not found.');
  const fy = first(t, [
    [new RegExp(`fiscal year[^.]{0,80}?\\b(?:end|ends|ending|shall end)\\s+on\\s+(?:the )?last day of\\s+(${Object.keys(MONTH_END).join('|')})`, 'i'), 0.9],
    [new RegExp(`fiscal year[^.]{0,80}?\\b(?:end|ends|ending|shall end)\\s+on\\s+(?:the )?(${Object.keys(MONTH_END).join('|')})\\s+(\\d{1,2})`, 'i'), 0.92],
  ]);
  if (fy) {
    const mo = fy[0][1].toLowerCase();
    const val = fy[0][2] ? `${MONTH_END[mo].slice(0, 2)}-${String(+fy[0][2]).padStart(2, '0')}` : MONTH_END[mo];
    c.add('fiscalYearEnd', val, fy[0], fy[1]);
  } else c.warn('No fiscal year end is stated.');
  return c;
}

// ---------------------------------------------------------------------------------------------- written consents
const CLS = '((?:Series [A-Z][A-Za-z0-9-]* )?(?:Class [A-Z] )?(?:Common|Preferred) Stock)';
function extractConsent(t) {
  const c = collector();
  const board = t.match(/written consent (?:in lieu of (?:a |the )?(?:special |annual |organizational )?meeting )?of the (?:board of directors|directors)|action (?:taken )?by (?:unanimous )?written consent of the (?:board of directors|directors)|\bthe Board of Directors of [^.]{2,60}, acting by unanimous written consent/i);
  const holders = t.match(/written consent (?:in lieu of (?:a |the )?(?:special |annual )?meeting )?of the (?:stockholders|sole stockholder|holders)|action (?:taken )?by (?:the )?(?:written consent of the )?(?:stockholders|sole stockholder)/i);
  const head = t.slice(0, 400);
  const bFirst = board && (!holders || (t.search(/written consent[^.]{0,60}board|board[^.]{0,60}written consent/i) <= t.search(/written consent[^.]{0,60}stockholder|stockholder[^.]{0,60}written consent/i)));
  const which = board && holders ? (/stockholder|sole stockholder/i.test(head) && !/board of directors/i.test(head) ? 'stockholder' : (bFirst ? 'board' : 'stockholder')) : board ? 'board' : holders ? 'stockholder' : '';
  if (which) c.add('consentType', which, which === 'board' ? board : holders, 0.92); else c.warn('Could not tell whether this is a board or a stockholder consent.');
  const dt = first(t, [
    [new RegExp(`(?:Effective Date|Dated|Date)\\s*:\\s*(${DATE_SRC})`, 'i'), 0.9],
    [new RegExp(`(?:effective )?as of\\s+(${DATE_SRC})`, 'i'), 0.88],
    [new RegExp(`dated\\s+(?:as of\\s+)?(${DATE_SRC})`, 'i'), 0.85],
  ]);
  if (dt && parseDate(dt[0][1])) c.add('effectiveDate', parseDate(dt[0][1]), dt[0], dt[1]); else c.warn('The date of the consent was not found.');
  const co = t.match(/(?:directors|stockholders?|holders)(?: of the Corporation)? of\s+(.{2,70}?(?:Inc|Corp|Corporation|LLC|Co|Ltd|PBC)\.?),? an? [A-Z][a-z]+ (?:corporation|limited liability company)/) || t.match(/(?:BOARD OF DIRECTORS|STOCKHOLDERS|SOLE STOCKHOLDER) OF\s+(.{2,70}?(?:Inc|Corp|Corporation|LLC|Co|Ltd|PBC)\.?)(?=\s|$)/i);
  if (co) c.add('company', co[1].trim(), co, 0.85);

  // each RESOLVED clause up to the next one
  const parts = t.split(/(?=\bRESOLVED\b|\bResolved\b)/).filter((x) => /^(?:RESOLVED|Resolved)\b/.test(x));
  const counts = { issuance: 0, grant: 0, officer: 0 };
  for (const raw of parts) {
    const r = raw.length > 900 ? raw.slice(0, 900) : raw;
    // stock issuance: holder, shares, price, class
    const iss = r.match(new RegExp(`(?:issue|issuance|sell|sale)\\b[^.;]{0,60}?(?:to (${NAME}),?\\s+)?([0-9][0-9,]{0,12})\\s+shares of (?:the (?:Corporation|Company)['’]s |its )?${CLS}(?:\\s+(?:to|for sale to)\\s+(${NAME}))?[^.;]{0,100}?(?:at|for)\\s+(?:a (?:purchase )?price of\\s+)?\\$\\s*([0-9]*\\.?[0-9]+)\\s+per share`, 'i'));
    if (iss && !/\boption/i.test(iss[0].slice(0, 80))) {
      const holder = [pn(iss[1]), pn(iss[4])].find((x) => x && !STOP_NAME.test(x));
      if (holder && counts.issuance < 10) {
        const n = ++counts.issuance;
        c.add(`issuance${n}_holder`, holder.trim(), iss, 0.88); c.add(`issuance${n}_shares`, toNum(iss[2]), iss, 0.9);
        c.add(`issuance${n}_class`, iss[3].replace(/\b\w/g, (x) => x.toUpperCase()).replace(/\bstock\b/i, 'Stock'), iss, 0.9); c.add(`issuance${n}_price`, toNum(iss[5]), iss, 0.9);
      }
    }
    // option grant
    const gr = r.match(new RegExp(`grant(?:s|ed)?\\s+(?:to\\s+)?(${NAME}),?\\s+(?:an?\\s+)?((?:incentive|nonstatutory|non-statutory|non-qualified|nonqualified)\\s+stock\\s+)?options?\\s+to purchase\\s+([0-9][0-9,]{0,12})\\s+shares of ${CLS}[^.;]{0,100}?(?:exercise price of|at)\\s+\\$\\s*([0-9]*\\.?[0-9]+)\\s+per share`, 'i'));
    if (gr && pn(gr[1]) && !STOP_NAME.test(pn(gr[1])) && counts.grant < 10) {
      const n = ++counts.grant;
      c.add(`grant${n}_holder`, pn(gr[1]), gr, 0.88); c.add(`grant${n}_shares`, toNum(gr[3]), gr, 0.9); c.add(`grant${n}_strike`, toNum(gr[5]), gr, 0.9);
      c.add(`grant${n}_type`, /^incentive/i.test(gr[2] || '') ? 'ISO' : gr[2] ? 'NSO' : 'ISO', gr, gr[2] ? 0.9 : 0.55);
    }
    // equity plan adoption and reserve
    const plan = r.match(/(?:adopt|approv)\w*\s+(?:the\s+)?((?:20\d\d |[A-Z][A-Za-z]+ )*(?:Equity Incentive|Stock Incentive|Stock Option|Stock|Incentive) Plan)\b/);
    if (plan) {
      c.add('plan_name', plan[1].trim(), plan, 0.9);
      const rs = r.match(/(?:reserv\w+\s+(?:a total of\s+)?|reserve of\s+)([0-9][0-9,]{2,})\s+shares|([0-9][0-9,]{2,})\s+shares of (?:the (?:Corporation|Company)['’]s )?Common Stock (?:are|be|is) (?:hereby )?reserved/i);
      if (rs) c.add('plan_reserve', toNum(rs[1] || rs[2]), rs, 0.9);
    }
    // 409A valuation
    const v = r.match(/\b(?:adopt|accept|approv|determin|rely)\w{0,20}[^.;]{0,120}?409A[^.;]{0,200}/i);
    if (v) {
      c.add('valuation409a_adopted', true, v, 0.88);
      const fm = v[0].match(/(?:fair market value|value)[^$.;]{0,80}\$\s*([0-9]*\.?[0-9]+)\s+per share/i) || r.match(/\$\s*([0-9]*\.?[0-9]+)\s+per share/);
      if (fm) c.add('valuation409a_fmv', toNum(fm[1]), fm, 0.85);
      const vd = r.match(new RegExp(`(?:as of|dated|report dated)\\s+(${DATE_SRC})`, 'i'));
      if (vd && parseDate(vd[1])) c.add('valuation409a_date', parseDate(vd[1]), vd, 0.8);
    }
    // officer appointments
    for (const om of r.matchAll(new RegExp(`(?:appoint|elect)\\w*\\s+(${NAME})\\s+as\\s+(?:the\\s+)?(?:Corporation['’]s\\s+|Company['’]s\\s+)?((?:Chief|President|Secretary|Treasurer|Vice)[A-Za-z ]{0,40}?)(?=[,.;]|\\s+(?:of|to|effective|until|and)\\b|$)`, 'g'))) {
      if (!pn(om[1]) || STOP_NAME.test(pn(om[1])) || counts.officer >= 10) continue;
      const n = ++counts.officer;
      c.add(`officer${n}_name`, pn(om[1]), om, 0.88); c.add(`officer${n}_title`, om[2].trim(), om, 0.88);
    }
  }
  if (!parts.length) c.warn('No "RESOLVED" clauses were found, so no actions could be read.');
  else if (!counts.issuance && !counts.grant && !counts.officer && !c.fields.plan_name && !c.fields.valuation409a_adopted) c.warn('None of the recognised actions (stock issuance, option grant, plan, 409A, officers) were found in the resolutions.');
  return c;
}

// ---------------------------------------------------------------------------------------------- stock purchase agreement
const FREQ = { monthly: 1, quarterly: 3, annually: 12, yearly: 12, 'semi-annually': 6 };
function extractStockPurchase(t) {
  const c = collector();
  const pu = first(t, [
    [new RegExp(`and\\s+(${NAME})\\s*\\((?:the |“|")*(?:“|")?Purchaser(?:”|")?\\)`), 0.92],
    [new RegExp(`(?:Purchaser|Stockholder)\\s*:\\s*(${NAME})`), 0.8],
    [new RegExp(`(${NAME})\\s*\\((?:the )?[“"]Purchaser[”"]\\)`), 0.9],
  ]);
  if (pu && pn(pu[0][1]) && !STOP_NAME.test(pn(pu[0][1]))) c.add('purchaser', pn(pu[0][1]), pu[0], pu[1]); else c.warn('The purchaser was not found.');
  const co = t.match(/by and between\s+(.{2,70}?(?:Inc|Corp|Corporation|LLC|Co|Ltd|PBC)\.?)\s*,/i) || t.match(/(?:between|among)\s+(.{2,70}?(?:Inc|Corp|Corporation|LLC|Co|Ltd|PBC)\.?),? an? /i);
  if (co) c.add('company', co[1].trim(), co, 0.85);
  const sh = first(t, [
    [/(?:hereby )?(?:purchases?|agrees to purchase|shall purchase|acquires?)\s+([0-9][0-9,]{0,12})\s+shares/i, 0.92],
    [/([0-9][0-9,]{0,12})\s+shares of (?:the Company['’]s )?(?:Common|Preferred) Stock/i, 0.7],
  ]);
  if (sh) c.add('shares', toNum(sh[0][1]), sh[0], sh[1]); else c.warn('The number of shares was not found.');
  const pr = t.match(/(?:purchase )?price of\s+\$\s*([0-9]*\.?[0-9]+)\s+per share/i) || t.match(/\$\s*([0-9]*\.?[0-9]+)\s+per share/i);
  if (pr) c.add('price', toNum(pr[1]), pr, /price of/i.test(pr[0]) ? 0.93 : 0.7); else c.warn('The price per share was not found.');
  const dt = first(t, [
    [new RegExp(`(?:is )?made (?:and entered into )?(?:as of|on|effective)\\s+(${DATE_SRC})`, 'i'), 0.92],
    [new RegExp(`(?:Effective Date|dated as of|dated)\\s*:?\\s*(${DATE_SRC})`, 'i'), 0.85],
  ]);
  if (dt && parseDate(dt[0][1])) c.add('date', parseDate(dt[0][1]), dt[0], dt[1]); else c.warn('The date of the agreement was not found.');
  const cls = t.match(new RegExp(`shares of (?:the Company['’]s )?${CLS}`, 'i'));
  if (cls) c.add('class', cls[1].replace(/\b\w/g, (x) => x.toUpperCase()).replace(/\bstock\b/i, 'Stock'), cls, 0.85);
  // vesting
  const total = first(t, [
    [new RegExp(`vest(?:ing|s|ed)?[^.]{0,120}?(?:over|during|in a period of|period of)\\s+(?:a\\s+(?:period\\s+of\\s+)?)?(${NUMTOK})\\s*(months|years)`, 'i'), 0.9],
  ]);
  const cliff = first(t, [
    [new RegExp(`(?:${NUMTOK}\\s*%|\\d+/\\d+)\\s+of the Shares\\s+shall\\s+vest\\s+(?:on|upon)\\s+(?:the date\\s+)?(${NUMTOK})\\s+months?\\s+(?:after|following)`, 'i'), 0.88],
    [new RegExp(`(${NUMTOK})[- ]months?\\s+cliff|cliff of\\s+(${NUMTOK})\\s+months?`, 'i'), 0.9],
  ]);
  const next = t.match(new RegExp(`remaining\\s+(?:\\d+%\\s+of the\\s+)?Shares\\s+shall\\s+vest\\s+(?:in\\s+)?(?:equal\\s+)?(monthly|quarterly|annual)\\s+installments\\s+over\\s+the\\s+(?:next|following)\\s+(${NUMTOK})\\s+months`, 'i'));
  let months = total ? intOf(total[0][1]) * (/years/i.test(total[0][2]) ? 12 : 1) : NaN;
  const cliffMonths = cliff ? intOf(cliff[0][1] || cliff[0][2]) : NaN;
  if (Number.isNaN(months) && next && !Number.isNaN(cliffMonths)) months = cliffMonths + intOf(next[2]);
  if (!Number.isNaN(months)) c.add('vestingMonths', months, total ? total[0] : next, total ? total[1] : 0.8);
  if (!Number.isNaN(cliffMonths)) c.add('vestingCliff', cliffMonths, cliff[0], cliff[1]);
  const fq = t.match(/\b(monthly|quarterly|annually|yearly|semi-annually)\b[^.]{0,40}\b(?:installments?|vest)|vest[^.]{0,60}\b(?:in )?(?:equal )?(monthly|quarterly|annual|annually|yearly)\b/i);
  if (fq) { const w = (fq[1] || fq[2]).toLowerCase().replace(/^annual$/, 'annually'); if (FREQ[w]) c.add('vestingEvery', FREQ[w], fq, 0.85); }
  const vs = t.match(new RegExp(`(?:Vesting Commencement Date|vesting (?:start|commencement) date)(?: of| is| shall be)?\\s*:?\\s*(${DATE_SRC})`, 'i'));
  if (vs && parseDate(vs[1])) c.add('vestingStart', parseDate(vs[1]), vs, 0.92);
  const rep = t.match(/(?:Company|Corporation) (?:shall have|has) (?:the )?(?:irrevocable )?(?:right|option)[^.]{0,80}?repurchase[^.]{0,200}/i) || t.match(/\bRepurchase Option\b[^.]{0,160}/);
  if (rep) c.add('repurchaseOption', true, rep, 0.88);
  else if (!Number.isNaN(months)) c.warn('Vesting terms were found but no repurchase option clause was recognised.');
  if (Number.isNaN(months)) c.warn('No vesting schedule was recognised; the shares would be recorded as fully vested.');
  extractAcceleration(t, c);
  return c;
}

// Acceleration of the repurchase option on a change in control. Finds the sentence that ties a change in control to the
// repurchase option lapsing (or the shares vesting) and reads from it: single or double trigger, the percent, the window
// after and before the change in control, and whether Without Cause and Good Reason are named. The sentence itself is
// kept (accelerationClause) so a reviewer sees what the terms were read from. Nothing here decides what the clause means.
const CIC_SRC = '(?:Change (?:in|of) Control|Sale of the Company|Corporate Transaction|Acquisition Event|Change in Ownership)';
function extractAcceleration(t, c) {
  const flat = String(t).replace(/\s+/g, ' ');
  const sentences = flat.split(/(?<=[.!?])\s+(?=[A-Z0-9(“"])/);
  const hits = sentences.filter((s) => new RegExp(CIC_SRC, 'i').test(s) && /\b(?:lapses?|accelerat\w*|vest(?:s|ed)? (?:in full|as to|immediately)|fully vest\w*|become(?:s)? (?:fully )?vested)\b/i.test(s) && /\b(?:Repurchase Option|unvested|Restricted Stock|Shares)\b/.test(s));
  if (!hits.length) return;
  const s = hits.find((x) => /without\s+cause|good\s+reason/i.test(x)) || hits[0];
  const clause = s.length > 600 ? s.slice(0, 600) : s;
  const wc = /without\s+cause/i.test(s), gr = /good\s+reason/i.test(s);
  const double = (wc || gr) && /terminat|resign|dismiss|separat|cease/i.test(s);
  c.add('accelerationClause', clause, clause, 0.85);
  c.add('accelerationType', double ? 'double' : 'single', clause, 0.88);
  const pm = s.match(/(?:as to|of|by|to)\s+(\d{1,3}(?:\.\d+)?)\s*%/i) || s.match(/(\d{1,3}(?:\.\d+)?)\s*%\s+of\b/i);
  if (pm && +pm[1] > 0 && +pm[1] <= 100) c.add('accelerationPct', +pm[1], pm, 0.9);
  else if (/\b(?:all|any unvested|one hundred percent|in full|fully)\b/i.test(s)) c.add('accelerationPct', 100, clause, 0.75);
  else { c.add('accelerationPct', 100, clause, 0.5); c.warn('The acceleration clause gives no percentage; 100% is assumed.'); }
  if (double) {
    const mo = (m) => intOf(m[1]) * (/year/i.test(m[2]) ? 12 : 1);
    const after = s.match(new RegExp(`\\b(${NUMTOK})[\\s-]*(months?|years?)\\s+(?:following|after|subsequent to)\\b`, 'i'));
    const before = s.match(new RegExp(`\\b(${NUMTOK})[\\s-]*(months?|years?)\\s+(?:before|prior to|preceding)\\b`, 'i'));
    if (after && Number.isFinite(mo(after))) c.add('accelerationAfterMonths', mo(after), after, 0.88); else c.warn('An acceleration clause was found, but its window after the change in control was not recognised.');
    if (before && Number.isFinite(mo(before))) c.add('accelerationBeforeMonths', mo(before), before, 0.88);
    c.add('accelerationTriggers', [wc ? 'without_cause' : '', gr ? 'good_reason' : ''].filter(Boolean).join(','), clause, 0.85);
  }
}

// ---------------------------------------------------------------------------------------------- 83(b)
// A taxpayer identification number may appear on the form. It is deliberately never read.
function extractElection83b(t) {
  const c = collector();
  const tp = first(t, [
    [new RegExp(`(?:name of the (?:taxpayer|undersigned)|taxpayer['’]?s? name|name of taxpayer)[^:]{0,40}:\\s*(?:Name:\\s*)?(${NAME})`, 'i'), 0.9],
    [new RegExp(`Taxpayer\\s*:\\s*(${NAME})`), 0.88],
    [new RegExp(`Name\\s*:\\s*(${NAME})(?=\\s+(?:Address|Taxpayer|SSN|Social)\\b)`), 0.8],
  ]);
  if (tp) { const v = pn(tp[0][1].replace(/\s+(?:Address|Taxpayer|SSN|Social|Tax|Identification)\b.*$/, '')); if (!STOP_NAME.test(v)) c.add('taxpayer', v, tp[0], tp[1]); }
  if (!c.fields.taxpayer) c.warn('The taxpayer name was not found.');
  const sh = t.match(/(?:election is made is|made is|consists? of)\s+([0-9][0-9,]{0,12})\s+shares/i) || t.match(/([0-9][0-9,]{0,12})\s+shares of (?:the )?(?:common|restricted|[A-Z][a-z]+) (?:stock|common stock)/i);
  if (sh) c.add('shares', toNum(sh[1]), sh, /election is made/i.test(sh[0]) ? 0.92 : 0.75); else c.warn('The number of shares was not found.');
  const td = first(t, [
    [new RegExp(`(?:property was transferred|date of transfer|transferred to the undersigned)[^.]{0,40}?(?:on|is|was|:)\\s*(${DATE_SRC})`, 'i'), 0.92],
    [new RegExp(`transferred\\s+on\\s+(${DATE_SRC})`, 'i'), 0.9],
  ]);
  if (td && parseDate(td[0][1])) c.add('transferDate', parseDate(td[0][1]), td[0], td[1]); else c.warn('The date of transfer was not found.');
  const paid = t.match(/(?:undersigned )?paid\s+\$\s*([0-9][0-9,]*(?:\.\d+)?)/i) || t.match(/amount paid[^$]{0,60}\$\s*([0-9][0-9,]*(?:\.\d+)?)/i);
  if (paid) c.add('amountPaid', toNum(paid[1]), paid, 0.9); else c.warn('The amount paid was not found.');
  const fmv = t.match(/fair market value[^$]{0,260}?\$\s*([0-9][0-9,]*(?:\.\d+)?)/i);
  if (fmv) c.add('fairMarketValue', toNum(fmv[1]), fmv, 0.9); else c.warn('The fair market value was not found.');
  const yr = t.match(/taxable year[^.]{0,60}?(?:calendar year|year)\s+((?:19|20)\d\d)/i);
  if (yr) c.add('taxYear', +yr[1], yr, 0.88);
  const sd = t.match(new RegExp(`(?:Dated|Date signed|Signed on|Date)\\s*:\\s*(${DATE_SRC})`, 'i'));
  if (sd && parseDate(sd[1])) c.add('signedOn', parseDate(sd[1]), sd, 0.8);
  return c;
}

// ---------------------------------------------------------------------------------------------- YC post-money SAFE
function extractSafe(t) {
  const c = collector();
  // The anchor is the exact sentence of the YC form: "in exchange for the payment by {investor} (the “Investor”)
  // of ${amount} (the “Purchase Amount”) on or about {date}, {company}, a {state} corporation (the “Company”)".
  const m = t.match(new RegExp(`in exchange for the payment by\\s+(.+?)\\s+\\(the [“"]Investor[”"]\\)\\s+of\\s+\\$\\s*([0-9][0-9,]*(?:\\.\\d+)?)\\s+\\(the [“"]Purchase Amount[”"]\\)\\s+on or about\\s+(${DATE_SRC}),?\\s+(.+?),\\s+an?\\s+([A-Za-z ]+?)\\s+corporation`, 'i'));
  if (m) {
    c.add('investor', m[1].trim(), m, 0.95); c.add('amount', toNum(m[2]), m, 0.95);
    if (parseDate(m[3])) c.add('date', parseDate(m[3]), m, 0.95);
    c.add('company', m[4].trim(), m, 0.92); c.add('state', m[5].trim(), m, 0.9);
  } else {
    const inv = t.match(/payment by\s{1,20}(\S.{1,79}?)\s{1,20}\(the [“"]Investor[”"]\)/i), am = t.match(/\$\s*([0-9][0-9,]*(?:\.\d+)?)\s+\(the [“"]Purchase Amount[”"]\)/i), dt = t.match(new RegExp(`on or about\\s+(${DATE_SRC})`, 'i'));
    if (inv) c.add('investor', inv[1].trim(), inv, 0.7); if (am) c.add('amount', toNum(am[1]), am, 0.7); if (dt && parseDate(dt[1])) c.add('date', parseDate(dt[1]), dt, 0.7);
    c.warn('The opening sentence of the SAFE did not match the YC form exactly, so values were read individually with lower confidence.');
  }
  const cap = t.match(/[“"]?Post-Money Valuation Cap[”"]? is\s+\$\s*([0-9][0-9,]*(?:\.\d+)?)/i);
  if (cap) c.add('cap', toNum(cap[1]), cap, 0.95);
  const dr = t.match(/[“"]?Discount Rate[”"]? is\s+([0-9]*\.?[0-9]+)\s*%/i);
  // The YC form prints the "Discount Rate" as the share of the price the investor pays: 80% is a 20% discount.
  if (dr && +dr[1] > 0 && +dr[1] <= 100) c.add('discount', Math.round((100 - +dr[1]) * 100) / 10000, dr, 0.95);
  const mfn = /most favored nation|MFN/i.test(t) && !cap && !dr;
  const kind = mfn ? 'mfn' : cap && dr ? 'cap and discount' : cap ? 'cap' : dr ? 'discount' : '';
  if (kind) c.add('safeKind', kind, cap ? cap[0] : dr ? dr[0] : 'MFN', 0.9);
  if (!cap && !dr && !mfn) c.warn('Neither a valuation cap nor a discount rate was found.');
  return c;
}

// ---------------------------------------------------------------------------------------------- FAST advisor agreement
// The Founder Advisor Standard Template as Skala generates it: a page of key terms, the terms, usually a stock purchase
// agreement behind it, and SignWell's audit report as the last page, all in one PDF. The agreement takes effect on the date
// of the later signature. The audit report is only read: nothing here proves that the PDF or its signatures are genuine.
const Q = '[“”"]?\\s*';
function extractFast(t) {
  const c = collector();
  const audit = t.search(/Completed Document Audit Report/i);
  const body = audit < 0 ? t : t.slice(0, audit), report = audit < 0 ? '' : t.slice(audit);
  const party = (who) => body.match(new RegExp(`\\b${who} Signature\\b.{0,200}?(?:\\bCompany (.{2,90}?) )?\\bName (.{2,80}?) (?:Title .{1,60}? )?Email (\\S+@\\S+)`));
  const adv = party('ADVISOR'), co = party('COMPANY');
  if (adv) { c.add('advisor', (adv[1] || adv[2]).trim(), adv, 0.95); c.add('advisorEmail', adv[3].toLowerCase(), adv, 0.95); } else c.warn('The advisor was not found.');
  if (co && co[1]) c.add('company', co[1].trim(), co, 0.95);

  // equity: the key terms, checked against the stock purchase agreement in the same file
  const form = body.match(new RegExp(`Equity Terms\\s*${Q}Form\\s*:\\s*(.{3,60}?) Number of`, 'i'));
  const kind = form && (/option/i.test(form[1]) ? 'Stock options' : /stock|share/i.test(form[1]) ? 'Restricted stock' : form[1].trim());
  if (kind) c.add('equityForm', kind, form, 0.95);
  const sh = body.match(/Number of (?:Shares|Options|[A-Za-z ]{3,30}?)\s*:\s*([0-9][0-9,]*)/i);
  if (sh) c.add('shares', toNum(sh[1]), sh, 0.95); else c.warn('No number of shares or options was found. An agreement paid in cash or tokens has none.');
  const spa = body.match(new RegExp(`Purchaser['’]s Shares\\s*${Q}means ([0-9][0-9,]*) shares of (?:the )?Company['’]s ([a-z]+) stock`, 'i'));
  if (spa) {
    c.add('includesPurchaseAgreement', true, spa, 0.95);
    c.add('class', spa[2].charAt(0).toUpperCase() + spa[2].slice(1).toLowerCase() + ' Stock', spa, 0.9);
    if (sh && toNum(spa[1]) !== toNum(sh[1])) c.warn(`The key terms say ${sh[1]} shares but the stock purchase agreement in the same file says ${spa[1]}. Check which is right.`);
  }
  const pr = body.match(new RegExp(`Per-Share Price\\s*${Q}means \\$\\s*([0-9]*\\.?[0-9]+)`, 'i'));
  if (pr) c.add('price', toNum(pr[1]), pr, 0.95);

  const span = (m) => +m[1] * (/^y/i.test(m[2]) ? 12 : 1);
  const vest = body.match(/\bVesting\s*:\s*(?:Yes\s*:?\s*)?(\d{1,3})[- ]?(years?|months?)\b,?\s*(monthly|quarterly|annually|annual|yearly)?/i), noVest = body.match(/\bVesting\s*:\s*No\b/i);
  if (vest) { c.add('vestingMonths', span(vest), vest, 0.95); const w = (vest[3] || '').toLowerCase().replace(/^annual$/, 'annually'); if (FREQ[w]) c.add('vestingEvery', FREQ[w], vest, 0.95); }
  else if (noVest) c.add('vestingMonths', 0, noVest, 0.9); else c.warn('The vesting terms were not found.');
  const cliff = body.match(/\bCliff\s*:\s*(?:Yes\s*:?\s*)?(\d{1,3})[- ]?(years?|months?)\b/i), noCliff = body.match(/\bCliff\s*:\s*No\b/i);
  if (cliff) c.add('vestingCliff', span(cliff), cliff, 0.95); else if (noCliff) c.add('vestingCliff', 0, noCliff, 0.9);
  const each = body.match(/an additional 1\/(\d{1,3}) of the Shares will vest/i);
  if (each && vest && /month/i.test(vest[3] || '') && +each[1] !== span(vest)) c.warn(`The key terms vest over ${span(vest)} months but the stock purchase agreement vests 1/${each[1]} a month. Check which is right.`);
  extractAcceleration(body, c);

  // signatures: the dates printed under the signature blocks, and the audit report
  const block = body.match(/\bADVISOR Signature\b.*?(?=Document ID|\b1\. Services\b|$)/);
  const printed = block ? datesIn(block[0]) : [];
  const signed = [...report.matchAll(new RegExp(`(${DATE_SRC}) (\\d{2}:\\d{2}):\\d{2} UTC ([^()]{2,80}?) signed the document \\((\\S+?@\\S+?)\\)`, 'gi'))].map((m) => ({ m: m[0], on: parseDate(m[1]), at: m[2], name: m[3].trim(), email: m[4].toLowerCase() }));
  const id = report.match(/Document ID:\s*([0-9a-f-]{20,40})/i);
  const otherId = !!id && [...body.matchAll(/Document ID:\s*([0-9a-f-]{20,40})/gi)].some((m) => m[1] !== id[1]);
  if (!report) c.warn("SignWell's audit report was not found in this file, so there is no record here of who signed and when.");
  else {
    if (id) c.add('signingId', id[1], id, 0.95);
    if (signed.length) c.add('signatures', signed.map((s) => `${s.name} (${s.email}) ${s.on} ${s.at} UTC`).join('; '), signed[signed.length - 1].m, 0.95);
    const missing = [co, adv].filter((p) => p && !signed.some((s) => s.email === p[3].toLowerCase())).map((p) => p[2].trim());
    if (missing.length) c.warn(`SignWell's audit report does not show a signature by ${missing.join(' or ')}.`);
    if (otherId) c.warn("The document ID on the pages is not the one in SignWell's audit report. The report may belong to another document.");
    const both = co && adv && !missing.length;
    if (both && id && !otherId) c.signedElsewhere = { service: 'SignWell', id: id[1], signers: signed.map(({ name, on }) => ({ name, on })) };
    if (both) { const last = signed.reduce((a, s) => (s.on > a.on ? s : a)); c.add('date', last.on, last.m, 0.95); if (printed.length && [...printed].sort().pop() !== last.on) c.warn(`The later date printed by the signatures is ${[...printed].sort().pop()}, but SignWell's audit report shows the last signature on ${last.on}.`); }
  }
  if (!c.fields.date) {
    if (!report && printed.length && (block[0].match(new RegExp(DATE_SRC, 'gi')) || []).length > 1) c.add('date', [...printed].sort().pop(), block[0].slice(-200), 0.6);
    else c.warn('It could not be confirmed that both sides signed, so no effective date was filled in.');
  }
  return c;
}

// ---------------------------------------------------------------------------------------------- formation documents
// Light readers for the rest of a formation set. They read names, numbers and dates only: a taxpayer ID or SSN printed on
// an SS-4, Form 8821 or 83(b) form is never read.
const cleanNm = (v) => { const n = pn(String(v || '').replace(/\s+(?:Address|Date|Title|Inc|Corp)\b.*$/, '')); return n && !STOP_NAME.test(n) ? n : ''; };
const COMPANY_RE = '.{2,70}?(?:Inc|Corp|Corporation|LLC|Co|Ltd|PBC)\\.?';
function extractSs4(t) {
  const c = collector();
  const nm = t.match(new RegExp(`Legal name of entity[^:]{0,40}:?\\s*(${COMPANY_RE})(?=\\s|$)`, 'i'));
  if (nm) c.add('legalName', nm[1].trim(), nm, 0.7); else c.warn('The legal name was not found.');
  const rp = t.match(new RegExp(`Name of responsible party\\s*:?\\s*(${NAME})`, 'i'));
  if (rp && cleanNm(rp[1])) c.add('responsibleParty', cleanNm(rp[1]), rp, 0.7);
  const ds = t.match(new RegExp(`Date business started or acquired[^:0-9A-Za-z]{0,20}:?\\s*(${DATE_SRC})`, 'i'));
  if (ds && parseDate(ds[1])) c.add('dateStarted', parseDate(ds[1]), ds, 0.8);
  const cm = t.match(/Closing month of accounting year\s*:?\s*([A-Za-z]{3,9})/i);
  if (cm) c.add('closingMonth', cm[1], cm, 0.8);
  const ty = t.match(/Type of entity[^:]{0,30}:?\s*(Corporation|LLC|Partnership|Sole proprietor|Other)/i);
  if (ty) c.add('entityType', ty[1], ty, 0.7);
  return c;
}
function extract8821(t) {
  const c = collector();
  const tp = t.match(new RegExp(`Taxpayer name\\s*:?\\s*(${COMPANY_RE})(?=\\s|$)`, 'i'));
  if (tp) c.add('taxpayerName', tp[1].trim(), tp, 0.7); else c.warn('The taxpayer name was not found.');
  const ap = t.match(new RegExp(`Appointee(?: name)?\\s*:?\\s*(${NAME})`));
  if (ap && cleanNm(ap[1])) c.add('appointee', cleanNm(ap[1]), ap, 0.65);
  const dt = t.match(new RegExp(`(?:Date|Signed)\\s*:?\\s*(${DATE_SRC})`, 'i'));
  if (dt && parseDate(dt[1])) c.add('signedOn', parseDate(dt[1]), dt, 0.6);
  return c;
}
function extractIncorporatorConsent(t) {
  const c = collector();
  const inc = first(t, [[new RegExp(`(${NAME}),?\\s*,?\\s*(?:the )?Sole Incorporator`), 0.85], [new RegExp(`Sole Incorporator\\s*:\\s*(?:/s/\\s*)?(${NAME})`), 0.8]]);
  if (inc && cleanNm(inc[0][1])) c.add('incorporator', cleanNm(inc[0][1]), inc[0], inc[1]); else c.warn('The sole incorporator was not found.');
  const dt = first(t, [[new RegExp(`(?:Dated|Date|effective(?: as of)?|as of)\\s*:?\\s*(${DATE_SRC})`, 'i'), 0.85]]);
  if (dt && parseDate(dt[0][1])) c.add('effectiveDate', parseDate(dt[0][1]), dt[0], dt[1]);
  const co = t.match(new RegExp(`(?:BYLAWS|incorporator) of\\s+(${COMPANY_RE})(?=[\\s,]|$)`, 'i'));
  if (co) c.add('company', co[1].trim(), co, 0.7);
  const dir = t.match(new RegExp(`(?:elect(?:s|ed)?|appoint(?:s|ed)?)[^.:]{0,60}(?:as )?(?:the )?(?:initial )?directors?[^:.]{0,20}:\\s*(${NAME}(?:\\s*(?:,|and)\\s*${NAME})*)`, 'i'));
  if (dir) dir[1].split(/\s*(?:,|\band\b)\s*/).map(cleanNm).filter(Boolean).slice(0, 8).forEach((n, i) => c.add(`director${i + 1}_name`, n, dir, 0.75));
  const by = t.match(/adopt(?:s|ed)?[^.]{0,40}bylaws/i);
  if (by) c.add('bylawsAdopted', true, by, 0.85);
  return c;
}
function extractSecretaryCertificate(t) {
  const c = collector();
  const sec = t.match(new RegExp(`(?:I,\\s*|undersigned,\\s*)(${NAME}),?\\s*(?:hereby certify[^.]{0,80}?)?(?:the )?(?:duly (?:elected|appointed)[^.]{0,40})?Secretary`));
  if (sec && cleanNm(sec[1])) c.add('secretary', cleanNm(sec[1]), sec, 0.75); else c.warn('The secretary was not found.');
  const co = t.match(new RegExp(`Secretary of\\s+(${COMPANY_RE})(?=[\\s,]|$)`, 'i'));
  if (co) c.add('company', co[1].trim(), co, 0.8);
  const dt = t.match(new RegExp(`(?:Dated|Date)\\s*:?\\s*(${DATE_SRC})`, 'i'));
  if (dt && parseDate(dt[1])) c.add('date', parseDate(dt[1]), dt, 0.8);
  const by = t.match(/[^.]{0,60}bylaws[^.]{0,60}/i);
  if (by) c.add('certifiesBylaws', true, by, 0.8);
  return c;
}
function extractCiiaa(t) {
  const c = collector();
  const em = first(t, [[new RegExp(`(${NAME})\\s*\\((?:the )?[“"]?Employee`), 0.85], [new RegExp(`Employee\\s*:\\s*(${NAME})`), 0.8], [new RegExp(`between\\s+${COMPANY_RE},?\\s+(?:and|&)\\s+(${NAME})`, 'i'), 0.75]]);
  if (em && cleanNm(em[0][1])) c.add('employee', cleanNm(em[0][1]), em[0], em[1]); else c.warn('The employee name was not found.');
  const co = t.match(new RegExp(`(?:between|by and between)\\s+(${COMPANY_RE}),?\\s+(?:and|&|an?)\\b`, 'i'));
  if (co) c.add('company', co[1].trim(), co, 0.7);
  const dt = t.match(new RegExp(`(?:Effective Date|dated|as of|Date)\\s*:?\\s*(${DATE_SRC})`, 'i'));
  if (dt && parseDate(dt[1])) c.add('date', parseDate(dt[1]), dt, 0.8);
  return c;
}
function extractIndemnification(t) {
  const c = collector();
  const ie = first(t, [[new RegExp(`(${NAME})\\s*\\((?:the )?[“"]?Indemnitee`), 0.88], [new RegExp(`Indemnitee\\s*:\\s*(${NAME})`), 0.8]]);
  if (ie && cleanNm(ie[0][1])) c.add('indemnitee', cleanNm(ie[0][1]), ie[0], ie[1]); else c.warn('The indemnitee was not found.');
  const co = t.match(new RegExp(`(?:between|by and between)\\s+(${COMPANY_RE}),?\\s+(?:and|an?)\\b`, 'i'));
  if (co) c.add('company', co[1].trim(), co, 0.8);
  const dt = t.match(new RegExp(`(?:made|entered into|dated)(?: and entered into)? (?:as of|on|effective)?\\s*(${DATE_SRC})`, 'i'));
  if (dt && parseDate(dt[1])) c.add('date', parseDate(dt[1]), dt, 0.8);
  return c;
}
function extractEscrow(t) {
  const c = collector();
  const hd = first(t, [[new RegExp(`(?:Purchaser|Stockholder|Holder)\\s*:\\s*(${NAME})`), 0.75], [new RegExp(`and\\s+(${NAME})\\s*\\((?:the )?[“"]?(?:Purchaser|Stockholder|Holder)`), 0.85]]);
  if (hd && cleanNm(hd[0][1])) c.add('holder', cleanNm(hd[0][1]), hd[0], hd[1]); else c.warn('The stockholder was not found.');
  const dt = t.match(new RegExp(`(?:dated|as of|Date)\\s*:?\\s*(${DATE_SRC})`, 'i'));
  if (dt && parseDate(dt[1])) c.add('date', parseDate(dt[1]), dt, 0.75);
  return c;
}
function extractStockAssignment(t) {
  const c = collector();
  const as = t.match(new RegExp(`For value received,?\\s+(${NAME})\\s+hereby`, 'i'));
  if (as && cleanNm(as[1])) c.add('assignor', cleanNm(as[1]), as, 0.75);
  const sh = t.match(/([0-9][0-9,]{2,})\s+shares/i);
  if (sh) c.add('shares', toNum(sh[1]), sh, 0.7);
  const dt = t.match(new RegExp(`(?:Dated|Date)\\s*:?\\s*(${DATE_SRC})`, 'i'));
  if (dt && parseDate(dt[1])) c.add('date', parseDate(dt[1]), dt, 0.7);
  return c;
}
function extractStockCertificate(t) {
  const c = collector();
  const hd = t.match(new RegExp(`certif(?:y|ies) that\\s+(${NAME})\\s+is the (?:registered )?(?:holder|owner) of\\s+([0-9][0-9,]*)\\s+(?:fully paid and non-?assessable\\s+)?shares`, 'i'));
  if (hd && cleanNm(hd[1])) { c.add('holder', cleanNm(hd[1]), hd, 0.9); c.add('shares', toNum(hd[2]), hd, 0.9); } else c.warn('The holder and share count were not found.');
  const cl = t.match(new RegExp(`shares of (?:the )?${CLS}`, 'i'));
  if (cl) c.add('class', cl[1].replace(/\b\w/g, (x) => x.toUpperCase()).replace(/\bstock\b/i, 'Stock'), cl, 0.8);
  const no = t.match(/CERTIFICATE\s+(?:NO\.?|NUMBER)\s*:?\s*([A-Z0-9-]{1,16})/i);
  if (no) c.add('certificateNumber', no[1], no, 0.85);
  const dt = t.match(new RegExp(`(?:Dated|Date|issued)\\s*:?\\s*(?:on |as of )?(${DATE_SRC})`, 'i'));
  if (dt && parseDate(dt[1])) c.add('date', parseDate(dt[1]), dt, 0.75);
  return c;
}
function extractProof83b(t) {
  const c = collector();
  const tp = t.match(new RegExp(`(?:Taxpayer|Sender|From|Name)\\s*:\\s*(${NAME})`));
  if (tp && cleanNm(tp[1])) c.add('taxpayer', cleanNm(tp[1]), tp, 0.6);
  const mo = first(t, [[new RegExp(`(?:Mailed|Postmark(?:ed)?|Date Mailed|Accepted|Acceptance Date)\\s*(?:on|date)?\\s*:?\\s*(${DATE_SRC})`, 'i'), 0.85]]);
  if (mo && parseDate(mo[0][1])) c.add('mailedOn', parseDate(mo[0][1]), mo[0], mo[1]); else c.warn('The mailing date was not found.');
  const dv = t.match(new RegExp(`Delivered(?: on)?\\s*:?\\s*(${DATE_SRC})`, 'i'));
  if (dv && parseDate(dv[1])) c.add('deliveredOn', parseDate(dv[1]), dv, 0.8);
  const tr = t.match(/(?:Tracking (?:Number|#)|Article Number)\s*:?\s*((?:\d[ ]?){20,22}|[A-Z]{2}\d{9}[A-Z]{2})/i);
  if (tr) c.add('tracking', tr[1].replace(/\s/g, ''), tr, 0.8);
  return c;
}

// ---------------------------------------------------------------------------------------------- state annual report
// An annual report, annual list or statement of information filed with a secretary of state. It restates the entity's
// file number, principal office and agent. The agent it names is the agent in the state it was filed in, which is not
// always the state of incorporation (a Delaware company's California statement names its California agent).
const ENTITY_NAME = (label) => new RegExp(`(?:${label})\\s*:\\s*(.{2,90}?${ENTITY_SUFFIX})(?=\\s|$)`, 'i');
const FILE_NO_RE = /(?:Entity|File|Document|Registration|Corporation|Corporate|Charter|Business|SOS|Secretary of State File) (?:Number|No\.?|#|ID)\s*:?\s*([A-Z]{0,2}[0-9][0-9-]{3,14})\b/i;
function extractAnnualReport(t) {
  const c = collector();
  const nm = t.match(ENTITY_NAME('(?:Entity|Corporation|Company|Business|Legal|Exact) Name(?: of (?:the )?(?:Entity|Corporation|Company))?|Name of (?:the )?(?:Entity|Corporation|Company)'));
  if (nm) c.add('name', nm[1].trim(), nm, 0.9); else c.warn('The entity name was not found.');
  readState(c, t);
  const fn = t.match(FILE_NO_RE);
  if (fn) c.add('fileNumber', fn[1], fn, 0.9); else c.warn('The state file number was not found.');
  readAgent(c, t);
  const pa = t.match(new RegExp(`(?:street address of (?:the )?principal (?:executive )?office|principal (?:executive )?office(?: address)?|principal place of business|principal address|business address)(?: in [A-Z][a-z]+(?: [A-Z][a-z]+)?)?\\s*:?\\s*(${ADDRESS_SRC})`, 'i'));
  if (pa) c.add('principalAddress', pa[1].replace(/\s+/g, ' ').trim(), pa, 0.88);
  const yr = first(t, [
    [/Report Year\s*:?\s*((?:19|20)\d\d)\b/i, 0.92],
    [/\b((?:19|20)\d\d) (?:Annual|Biennial) (?:Report|List|Statement)\b/i, 0.9],
    [/(?:Annual|Biennial) (?:Report|List|Statement)(?: for(?: the year)?| year)\s*:?\s*((?:19|20)\d\d)\b/i, 0.88],
  ]);
  if (yr) c.add('reportYear', +yr[0][1], yr[0], yr[1]);
  const fd = t.match(new RegExp(`(?:Date Filed|Filing Date|Filed(?: on| Date)?)\\s*:?\\s*(${DATE_SRC})`, 'i'));
  if (fd && parseDate(fd[1])) c.add('filingDate', parseDate(fd[1]), fd, 0.88);
  return c;
}

// ---------------------------------------------------------------------------------------------- certificate of good standing
function extractGoodStanding(t) {
  const c = collector();
  const nm = first(t, [
    [new RegExp(`certify(?: that)?,?\\s*["“]?(.{2,90}?${ENTITY_SUFFIX})["”]?,?\\s+(?:a |an )?(?:is|was|has|remains|[A-Za-z]+ (?:corporation|company))\\b`, 'i'), 0.9],
    [ENTITY_NAME('(?:Entity|Corporation|Company|Business) Name'), 0.9],
  ]);
  if (nm) c.add('name', nm[0][1].trim(), nm[0], nm[1]); else c.warn('The entity name was not found.');
  readState(c, t);
  const status = first(t, [
    [/\b(?:Status|Standing)\s*:\s*(Active|Good Standing|In Existence|Current|Forfeited|Revoked|Delinquent|Suspended|Inactive|Dissolved|Void|Not in Good Standing)\b/i, 0.92],
    [/\b(?:is|remains) (in good standing)\b/i, 0.9],
  ]);
  const sv = status && status[0][1];
  if (status) c.add('status', /good standing/i.test(sv) && !/not/i.test(sv) ? 'Good standing' : sv.charAt(0).toUpperCase() + sv.slice(1).toLowerCase(), status[0], status[1]); else c.warn('The standing or status was not found.');
  const dt = first(t, [
    [new RegExp(`as of the (${DATE_SRC})`, 'i'), 0.9],
    [new RegExp(`(?:Date of (?:this )?Certificate|Certificate Date|Issued(?: on)?|Dated?)\\s*:?\\s*(${DATE_SRC})`, 'i'), 0.85],
    [/\bDate\s*:\s*(\d{1,2}[/-]\d{1,2}[/-]\d{2,4})\b/i, 0.85],
  ]);
  if (dt && parseDate(dt[0][1])) c.add('certificateDate', parseDate(dt[0][1]), dt[0], dt[1]); else c.warn('The date of the certificate was not found.');
  const fn = first(t, [[/File Number\s*:?\s*([0-9]{5,9})\b/i, 0.92], [FILE_NO_RE, 0.9], [/\b([0-9]{7})\s+8300\b/, 0.8]]);
  if (fn) c.add('fileNumber', fn[0][1], fn[0], fn[1]);
  const inc = t.match(new RegExp(`(?:incorporated|organized|formed|Date of (?:Incorporation|Formation|Organization)|Formation Date|Incorporation Date)\\s*(?:on|:)?\\s*(?:the )?(${DATE_SRC})`, 'i'));
  if (inc && parseDate(inc[1])) c.add('incorporatedOn', parseDate(inc[1]), inc, 0.88);
  const au = t.match(/Authentication(?: Number)?\s*[:#]?\s*([0-9]{6,12})\b/i);
  if (au) c.add('authenticationNumber', au[1], au, 0.9);
  return c;
}

// ---------------------------------------------------------------------------------------------- entry points
const EXTRACTORS = {
  ein_notice: (t) => extractEinLetter(t, 'ein_notice'), ein_verification: (t) => extractEinLetter(t, 'ein_verification'),
  agent_designation: extractAgent, charter: (t) => extractCharter(t, 'charter'), charter_amendment: (t) => extractCharter(t, 'charter_amendment'),
  franchise_tax: extractFranchiseTax, bylaws: extractBylaws, written_consent: extractConsent, stock_purchase: extractStockPurchase,
  election_83b: extractElection83b, safe: extractSafe, fast_agreement: extractFast,
  ss4: extractSs4, form_8821: extract8821, incorporator_consent: extractIncorporatorConsent, secretary_certificate: extractSecretaryCertificate, ciiaa: extractCiiaa,
  annual_report: extractAnnualReport, good_standing: extractGoodStanding,
  indemnification: extractIndemnification, escrow_instructions: extractEscrow, stock_assignment: extractStockAssignment, stock_certificate: extractStockCertificate, proof_83b: extractProof83b,
};
// -> { fields, warnings }. The text may be raw OCR output; it is normalized first. Unknown types give no fields.
export function extractFields(type, text) {
  const ex = EXTRACTORS[type];
  if (!ex) return { fields: {}, warnings: ['This document type is not recognised, so no fields were read. The file and its text are kept.'] };
  // snippets are substrings of the normalized text with its whitespace collapsed
  const { fields, warnings } = ex(normalizeOcrText(text).replace(/\s+/g, ' '));
  return { fields, warnings };
}

/**
 * Who signed a stored document with another signing service, read again from its text, so a document filed before this
 * existed is covered too and a field edited by hand does not count. Only a report that shows every party's signature and
 * carries the document's own ID is used. It is what the report says; the signatures themselves are not checked.
 * @param {{ type?: string, text?: string }} rec a stored document's record
 * @returns {{ service: string, id: string, signers: { name: string, on: string }[] } | null} null when it is not shown
 */
export function signedElsewhere(rec) {
  if (rec?.type !== 'fast_agreement' || !rec.text) return null;
  return extractFast(normalizeOcrText(rec.text).replace(/\s+/g, ' ')).signedElsewhere || null;
}

// ---------------------------------------------------------------------------------------------- labels for the review table
const LABELS = {
  ein: 'Employer identification number (EIN)', legalName: 'Legal name', dateAssigned: 'Date EIN assigned', letterDate: 'Date of the letter', taxForm: 'Tax form that applies',
  agentName: 'Registered agent', agentAddress: 'Agent address', effectiveDate: 'Effective date', state: 'State', company: 'Company',
  name: 'Corporation name', filingDate: 'State filing date', fileNumber: 'State file number', authenticationNumber: 'Authentication number', incorporator: 'Sole incorporator', totalAuthorized: 'Total authorized shares', par: 'Par value', amendmentKind: 'Kind',
  taxYear: 'Tax year', amount: 'Amount', dueDate: 'Due date',
  principalAddress: 'Principal office address', phone: 'Company phone', reportYear: 'Report year', status: 'Standing or status', certificateDate: 'Date of the certificate', incorporatedOn: 'Date of incorporation or formation',
  boardSizeMode: 'How the board size is set (fixed, range, resolution)', boardSize: 'Board size', boardMin: 'Board size, minimum', boardMax: 'Board size, maximum', fiscalYearEnd: 'Fiscal year end (MM-DD)',
  consentType: 'Consent of (board or stockholder)', plan_name: 'Equity plan adopted', plan_reserve: 'Shares reserved for the plan', valuation409a_adopted: '409A valuation adopted', valuation409a_fmv: '409A value per share', valuation409a_date: '409A valuation date',
  purchaser: 'Purchaser', shares: 'Shares', price: 'Price per share', date: 'Date', class: 'Share class', vestingMonths: 'Vesting length (months)', vestingCliff: 'Cliff (months)', vestingEvery: 'Vests every (months)', vestingStart: 'Vesting start date', repurchaseOption: 'Company repurchase option',
  accelerationType: 'Acceleration on a sale (single or double trigger)', accelerationPct: 'Acceleration: percent of unvested shares', accelerationAfterMonths: 'Acceleration window after a sale (months)', accelerationBeforeMonths: 'Acceleration window before a sale (months)', accelerationTriggers: 'Terminations that trigger it', accelerationClause: 'Acceleration clause (as read)',
  taxpayer: 'Taxpayer', transferDate: 'Date of transfer', amountPaid: 'Amount paid', fairMarketValue: 'Fair market value', signedOn: 'Date signed',
  responsibleParty: 'Responsible party', dateStarted: 'Date business started', closingMonth: 'Closing month of accounting year', entityType: 'Type of entity', taxpayerName: 'Taxpayer name', appointee: 'Appointee',
  secretary: 'Secretary', certifiesBylaws: 'Certifies the bylaws', employee: 'Employee', indemnitee: 'Indemnitee', holder: 'Holder', assignor: 'Assignor', certificateNumber: 'Certificate number', mailedOn: 'Date mailed', deliveredOn: 'Date delivered', tracking: 'Tracking number', bylawsAdopted: 'Adopts bylaws',
  investor: 'Investor', cap: 'Post-money valuation cap', discount: 'Discount (fraction, 0.2 = 20%)', safeKind: 'SAFE form',
  advisor: 'Advisor', advisorEmail: 'Advisor email', equityForm: 'Kind of equity', includesPurchaseAgreement: 'Includes a stock purchase agreement', signatures: "Signatures in SignWell's audit report", signingId: 'SignWell document ID',
};
const SUBLABELS = { name: 'name', kind: 'kind', authorized: 'authorized shares', par: 'par value', holder: 'holder', shares: 'shares', price: 'price per share', class: 'class', strike: 'exercise price', type: 'type (ISO or NSO)', title: 'title' };
export function fieldLabel(name) {
  if (LABELS[name]) return LABELS[name];
  const m = name.match(/^(class|issuance|grant|officer)(\d+)_(\w+)$/);
  if (m) return `${{ class: 'Share class', issuance: 'Stock issuance', grant: 'Option grant', officer: 'Officer' }[m[1]]} ${m[2]}: ${SUBLABELS[m[3]] || m[3]}`;
  return name;
}
// shown even when not found, so a missing value can be typed in
export const EXPECTED_FIELDS = {
  ein_notice: ['ein', 'legalName', 'dateAssigned', 'taxForm'], ein_verification: ['ein', 'legalName', 'dateAssigned', 'taxForm'],
  agent_designation: ['agentName', 'agentAddress', 'effectiveDate', 'state'],
  charter: ['name', 'state', 'filingDate', 'fileNumber', 'authenticationNumber', 'incorporator', 'agentName', 'agentAddress'], charter_amendment: ['name', 'state', 'filingDate', 'fileNumber', 'authenticationNumber'],
  franchise_tax: ['taxYear', 'amount', 'dueDate', 'fileNumber'], bylaws: ['boardSizeMode', 'fiscalYearEnd'],
  annual_report: ['name', 'state', 'fileNumber', 'agentName', 'agentAddress', 'principalAddress', 'reportYear', 'filingDate'],
  good_standing: ['name', 'state', 'status', 'certificateDate', 'fileNumber', 'incorporatedOn'],
  written_consent: ['consentType', 'effectiveDate'], stock_purchase: ['purchaser', 'shares', 'price', 'date', 'vestingMonths', 'vestingCliff', 'vestingStart'],
  election_83b: ['taxpayer', 'shares', 'transferDate', 'amountPaid', 'fairMarketValue', 'signedOn'], safe: ['investor', 'amount', 'cap', 'discount', 'date'],
  fast_agreement: ['advisor', 'advisorEmail', 'date', 'equityForm', 'shares', 'price', 'vestingMonths', 'vestingCliff', 'signatures'],
  ss4: ['legalName', 'responsibleParty', 'dateStarted', 'closingMonth'], form_8821: ['taxpayerName', 'appointee', 'signedOn'], incorporator_consent: ['incorporator', 'effectiveDate'], secretary_certificate: ['secretary', 'date'], ciiaa: ['employee', 'date'],
  indemnification: ['indemnitee', 'date'], escrow_instructions: ['holder', 'date'], stock_assignment: ['assignor', 'shares', 'date'], stock_certificate: ['holder', 'shares', 'class', 'certificateNumber', 'date'], proof_83b: ['taxpayer', 'mailedOn', 'deliveredOn', 'tracking'], unknown: [],
};
const DATE_FIELDS = /(?:^|_)(?:date|effectiveDate|filingDate|dueDate|transferDate|vestingStart|letterDate|dateAssigned|signedOn|dateStarted|mailedOn|deliveredOn|certificateDate|incorporatedOn)$|^valuation409a_date$/;
const NUM_FIELDS = /^(?:shares|price|amount|cap|discount|par|taxYear|reportYear|totalAuthorized|boardSize|boardMin|boardMax|vestingMonths|vestingCliff|vestingEvery|accelerationPct|accelerationAfterMonths|accelerationBeforeMonths|amountPaid|fairMarketValue|plan_reserve|valuation409a_fmv)$|_(?:shares|price|authorized|par|strike)$/;
const BOOL_FIELDS = /^(?:repurchaseOption|includesPurchaseAgreement|valuation409a_adopted|bylawsAdopted|certifiesBylaws)$/;
// 'date' | 'number' | 'bool' | 'text': the kind of input the review table shows
export const fieldKind = (name) => BOOL_FIELDS.test(name) ? 'bool' : (DATE_FIELDS.test(name) && name !== 'date' ? 'date' : name === 'date' ? 'date' : NUM_FIELDS.test(name) ? 'number' : 'text');
export function analyzeDocument(text, forceType = null) {
  const norm = normalizeOcrText(text);
  const cls = classifyDocument(norm);
  const type = forceType || cls.type;
  return { text: norm, type, confidence: forceType ? 1 : cls.confidence, signals: cls.signals, ...extractFields(type, norm) };
}
