// @ts-check
// The buttons a view-only user keeps: each only shows, prints, copies out or downloads what that user can already
// read, and records nothing. A button that is not listed here is disabled for them, so a new one stays disabled
// until someone has checked that it writes nothing and calls no route a viewer is refused.

/** @type {ReadonlySet<string>} by data-act */
export const READ_ACTIONS = new Set([
  // moving around the page
  'expand', 'expandall', 'menu', 'sm-tab', 'sm-custom',
  // downloads
  'csv', 'export', 'notice-csv', 'ct-xlsx', 'ex-csv', 'pf-csv', 'sh-csv', 'sh-xlsx', 'ledger-csv', 'ledger-xlsx',
  'rounds-csv', 'rounds-xlsx', 'rp-gen', 'rp-xlsx', 'bld-csv-saved', 'bld-xlsx-saved', 'f3921-csv', 'f3921-xlsx',
  'ocf-export', 'journey-svg', 'val-package', 'val-run-package', 'word-original', 'word-again', 'word-bulk',
  'word-download', 'word-zip',
  // previews and printing
  'word-preview', 'doc', 'pkt-doc', 'fr-print', 'upd-open', 'cs-print', 'slip-open', 'slip-all', 'rp-print',
  'val-report', 'val-run-report',
]);
