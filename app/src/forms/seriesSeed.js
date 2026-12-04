// Series Seed financing documents: the public CC0 forms from https://github.com/CooleyLLP/seriesseed
// (the original Series Seed set by Fenwick & West / Ted Wang, and Cooley LLP's "Seed Note" fork).
// CC0 1.0 Universal permits adaptation; the wording is kept as published. Only the company name
// is filled in; their bracketed alternatives and blanks stay for the parties and their lawyers.
import eqTermSheet from './seriesSeed/eqTermSheet.js';
import eqBoardConsent from './seriesSeed/eqBoardConsent.js';
import eqStockholderConsent from './seriesSeed/eqStockholderConsent.js';
import eqInvestmentAgreement from './seriesSeed/eqInvestmentAgreement.js';
import eqRestatedCertificate from './seriesSeed/eqRestatedCertificate.js';
import eqQuestionnaire from './seriesSeed/eqQuestionnaire.js';
import noteTermSheet from './seriesSeed/noteTermSheet.js';
import noteBoardConsent from './seriesSeed/noteBoardConsent.js';
import notePromissoryNote from './seriesSeed/notePromissoryNote.js';
import noteQuestionnaire from './seriesSeed/noteQuestionnaire.js';

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const SRC_EQ = 'Series Seed documents (Fenwick & West / Cooley LLP), https://github.com/CooleyLLP/seriesseed, CC0 1.0';
const SRC_NOTE = 'Series Seed Notes documents (Cooley LLP), https://github.com/CooleyLLP/seriesseed, CC0 1.0';
const partyField = (label) => [{ name: 'party', label, type: 'party' }];

const make = (id, name, blurb, html, src, fields) => ({
  id, name, category: 'Financing', blurb, fields,
  render: ({ co }) => {
    const nm = co.name || '________';
    const body = html.replace(/\{\{COMPANY_UP\}\}/g, esc(nm.toUpperCase())).replace(/\{\{company\}\}/g, esc(nm));
    const de = /^delaware$|^de$/i.test(String(co.state || '').trim());
    return `${body}${de || !co.state ? '' : `<p class="note">These forms are written for Delaware corporations; ${esc(co.name)} is incorporated in ${esc(co.state)}, so a lawyer must adapt them.</p>`}
    <p class="note">Source: ${src}. Review with a lawyer before signing.</p>`;
  },
});

export const SERIES_SEED_TEMPLATES = [
  make('ss-term-sheet', 'Series Seed term sheet (preferred stock round)', 'The standard Series Seed term sheet for a priced round of Series Seed Preferred: price, liquidation preference, voting, board and key holders.', eqTermSheet, SRC_EQ, partyField('Lead investor')),
  make('ss-investment-agreement', 'Series Seed preferred stock investment agreement', 'The purchase agreement for a Series Seed priced round, with its definitions and terms. Goes with the restated certificate.', eqInvestmentAgreement, SRC_EQ, partyField('Purchaser')),
  make('ss-restated-certificate', 'Series Seed amended and restated certificate of incorporation', 'The charter amendment that creates the Series Seed Preferred Stock and sets its rights.', eqRestatedCertificate, SRC_EQ, []),
  make('ss-board-consent', 'Series Seed board consent', 'Directors approve the restated certificate and the Series Seed financing.', eqBoardConsent, SRC_EQ, []),
  make('ss-stockholder-consent', 'Series Seed stockholder consent', 'Stockholders approve the restated certificate and the financing.', eqStockholderConsent, SRC_EQ, partyField('Stockholder')),
  make('ss-investor-questionnaire', 'Series Seed investor suitability questionnaire', 'Each investor confirms accredited investor status before buying Series Seed preferred stock.', eqQuestionnaire, SRC_EQ, partyField('Investor')),
  make('ssn-term-sheet', 'Seed note term sheet (convertible notes round)', 'Terms for a round of convertible promissory notes: amount, interest, maturity, conversion and discount.', noteTermSheet, SRC_NOTE, partyField('Lead investor')),
  make('ssn-promissory-note', 'Seed note: convertible promissory note', 'The convertible promissory note itself, with interest, maturity and conversion into the next priced round.', notePromissoryNote, SRC_NOTE, partyField('Holder')),
  make('ssn-board-consent', 'Seed note board consent', 'Directors approve the convertible note financing.', noteBoardConsent, SRC_NOTE, []),
  make('ssn-investor-questionnaire', 'Seed note investor questionnaire', 'Each note investor confirms accredited investor status.', noteQuestionnaire, SRC_NOTE, partyField('Investor')),
];
