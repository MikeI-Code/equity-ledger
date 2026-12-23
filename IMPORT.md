# Importing an Open Cap Table Format (OCF) file

**Reports > Import Open Cap Table (OCF)** (or the command palette) opens a drawer. Pick a `.ocf.zip`, or select the
loose `.json` files together (manifest included). A single combined JSON file is also read. Viewers cannot import.

The drawer previews counts by object type, the stakeholders, a reconciliation table and everything skipped. Nothing is
saved until you press **Import as draft**.

## Where it goes

The ledger's draft issuance sets only hold plain share issues and option grants, so an import (transfers, exercises,
SAFEs, cancellations) cannot be a draft set. Instead the default is a **new company** built from the records, which
you can review and delete. In single-user local mode a separate company file is downloaded and your data is untouched.
Adding to the current company is refused unless you choose "add to this company"; if it already has ledger entries you
must also tick a confirmation. Merged stakeholders and classes are always added as new records, never matched.

## What maps

| OCF object | Ledger |
|---|---|
| Issuer (manifest) | company name, state, formation date |
| STAKEHOLDER | stakeholder |
| STOCK_CLASS | share class (authorized, price, par, liquidation preference, conversion ratio) |
| STOCK_PLAN | plan, plus a `pool` entry for the initial reserve |
| VALUATION (409A) | valuation |
| TX_STOCK_ISSUANCE | `issue` (restricted stock when it has recognisable vesting terms) |
| TX_EQUITY_COMPENSATION_ISSUANCE / TX_PLAN_SECURITY_ISSUANCE | `grant` (ISO, NSO, RSU, SAR) |
| TX_WARRANT_ISSUANCE | `grant` (warrant) |
| TX_CONVERTIBLE_ISSUANCE (SAFE, or a note with one simple rate) | `safe` |
| TX_*_EXERCISE | `exercise` (the resulting stock issuance is folded in) |
| TX_STOCK_TRANSFER | `transfer` (transferee read from the resulting security's issuance) |
| TX_STOCK_CANCELLATION (whole certificate) | `cancel_cert` |
| TX_EQUITY_COMPENSATION / PLAN_SECURITY / WARRANT cancellation | `forfeit` |
| TX_STOCK_REPURCHASE (restricted stock; a tender buyback from this app) | `repurchase` |
| TX_STOCK_CLASS_SPLIT | `split` |
| TX_STOCK_CONVERSION (preferred into common) | `convert_class` |
| TX_EQUITY_COMPENSATION_REPRICING | `reprice` |
| TX_CONVERTIBLE_CONVERSION | `safe_convert` |
| TX_*_RETRACTION | the retracted issuance is not imported |
| TX_STOCK_PLAN_POOL_ADJUSTMENT | `pool` entry (the difference from the previous reserve) |
| TX_STOCK_CLASS_AUTHORIZED_SHARES_ADJUSTMENT, TX_STOCK_CLASS_CONVERSION_RATIO_ADJUSTMENT | class field, latest value |
| TX_VESTING_START | vesting start date of the security |

Every entry keeps `origin: { format: 'ocf', id, object_type }`. (The field is `origin`, not `source`, because
`source` already holds the certificate source text the ledger uses, for example "SAFE conversion".) Dates are copied as
written (`YYYY-MM-DD`); an ISO date-time keeps its date part and invalid dates are skipped.

## What is skipped (never guessed)

Company-wide authorized adjustments, other stock-to-stock conversions (and the securities they produce),
partial cancellations and partial conversions, event or date based vesting, vesting acceleration, standalone returns to
the pool, transfers of options or SAFEs, convertibles with other mechanisms, stock issuances with no known class or
holder, acceptances, stakeholder change events, documents, financings, legend templates, unknown types. Grants whose
vesting terms are not a plain cliff-then-monthly schedule are skipped; the same terms on stock are imported as fully
vested with a warning. Each skip is listed with its reason.

## Files this app exported

OCF states only part of what the ledger records, so the export also writes lines starting `el:` in the comments of the
objects concerned: exact vesting figures, departures, restricted stock awards, settlements, SAR payments, tender
offers, split figures and anti-dilution adjustments. The import reads them back, so holdings, vesting, plan balances
and prices come out as they were. Other tools ignore these lines, and a file without them is read by the rules above.

The export does not hold the following, and lists whichever apply to the company in the file (`issuer.comments`), on
screen before the download, and in the assistant tool's answer. The import repeats the list as warnings.

- Phantom units (paid in cash, not securities).
- Performance conditions and their results (the units a result cancelled are written as cancellations).
- Acceleration terms and changes of control.
- Offers not yet answered (they read back as accepted) and award approval records.
- The history of SAFE, note and vesting amendments, corrections and merged stakeholders: the file has the terms and
  records in force.
- Board and internal valuations (only 409A valuations are written).

### Acceleration terms are not carried by OCF here (a known gap)

Awards and restricted stock can carry acceleration terms in the ledger: single or double trigger, the percent of unvested
shares, the window before and after a change in control and the qualifying terminations (see the README and
[MCP.md](MCP.md)). The export writes only the schedule (months, cliff, period) as OCF vesting terms. It does not write the
acceleration terms, and the import does not read them. OCF has no field for "accelerate N% if terminated without cause
within M months of a change in control". The closest constructs are event-based vesting conditions, which cannot say what
the terms mean, and the `TX_VESTING_ACCELERATION` transaction, which records an acceleration that has already happened (a
quantity on a date) rather than the terms that cause one. Both are left unmapped rather than guessed.

A round trip through OCF therefore drops the acceleration terms of an award or restricted stock certificate, and vested
counts on dates after an acceleration will differ. A `vesting_amend` entry (how terms are recorded for restricted stock
issued earlier) is written as the schedule of the shares, not as an event. Keep the terms with the agreement and re-enter them in the ledger
after an import.

## Reconciliation

The expected figures are worked out from the OCF alone (its quantities, reserves and unit counts): stock per holder and
class, units outstanding per holder, SAFE money per holder, unused plan reserve and fully diluted shares. They are
compared with the cap table the ledger derives from the converted records at the file's latest date. Any difference is
highlighted by holder; a skipped split, for example, shows up as the holder's missing shares.

# Importing a document (PDF or image)

Documents, then Import a document (or the command palette, or the scan box on the setup step). Everything up to the
final Apply happens in your browser; nothing is saved or changed before then.

1. **Read.** A PDF's text layer is used where it has one; image pages and scanned pages go through the bundled OCR
   engine. No third-party requests are made. Files up to 25 MB are accepted (PDF, PNG, JPEG).
2. **Detect the type.** A weighted-signal classifier picks one of: EIN notice (CP 575), EIN verification (147C),
   registered agent designation or change, certificate of incorporation, certificate of amendment or restatement,
   Delaware franchise tax report or notice, bylaws, board or stockholder consent, restricted or founder stock purchase
   agreement, 83(b) election, YC post-money SAFE, FAST advisor agreement, or unrecognised. The type can be changed in the drawer, and the
   fields are re-read.
3. **Review the fields.** Each field shows its value (editable), a confidence, and the exact sentence it was read from.
   Low confidence rows are highlighted. A value you edit is marked as yours.
4. **Review the proposed changes.** Each change is a checkbox. Changes that would alter the ledger are labelled, and
   differences from what is already recorded are shown as conflicts and are off by default. Consent issuances and
   grants become draft sets for the normal review; stock purchases and SAFEs become ledger entries only after an extra
   confirmation. A plan reserve becomes a pool entry. Nothing that is blocked can be selected.
5. **Apply.** The change is first tried on a copy, then the original and its record are stored, then the selected
   changes are applied and the record is updated with what was applied.

## What each type proposes

| Type | Proposes |
| --- | --- |
| EIN notice, 147C | company EIN, legal name, tax classification (conflict if the EIN differs from the one on record) |
| Registered agent | agent name and address, effective date (conflict if a different agent is on record) |
| Certificate of incorporation, amendment | company name and state, share classes with authorized shares and par, filing date, file number, authentication number, incorporator (conflict if authorization or par differ, or fewer shares are authorized than are already issued) |
| Franchise tax | tax year, amount and due date as a task |
| Bylaws | board size (fixed, range or by resolution) and fiscal year end (conflict if the seats differ) |
| Consent | issuance and grant drafts, plan reserve increase, 409A valuation, officers and signatories |
| Stock purchase agreement | a stock issuance with vesting and repurchase option (flags a duplicate) |
| 83(b) election | an election record linked to the grant or purchase (flags share or price mismatches). The taxpayer ID is never read |
| SAFE | a SAFE with amount, valuation cap and discount (the form prints the discount rate as 100 minus the discount, which is allowed for) |
| FAST advisor agreement | the advisor as a stakeholder and their shares or options as equity in waiting, never a ledger entry |

A FAST (Founder Advisor Standard Template) made and signed on Skala is one PDF: the key terms, usually a stock purchase
agreement, and SignWell's audit report as the last page. The effective date is the later signature in that report; it is
left empty unless the report shows both sides signed. An advisor is matched by name or email address. Importing the same
agreement again adds nothing. The audit report is read as text: the import does not prove that the PDF or its signatures
are genuine, and SignWell's PDFs carry no digital seal to check. If the file holds a signed stock purchase agreement, a
note asks you to settle with counsel whether the shares were already sold.

## Where the files are kept

Server mode: the PDF and its record are two separate AES-256-GCM ciphertexts per company, with the company and document
id bound in as associated data, so a copy moved to another company or document fails to decrypt. Bytes are not part of
the company JSON. Run `server/migrations/006_documents.sql`. Viewers can read and download; owners and admins can
upload and delete. Browser-only mode: IndexedDB in this browser, keyed by account.
A Vercel-style deployment caps request bodies near 4.5 MB, so larger uploads need the bundled server (`serve.mjs` sets
no body limit on this route beyond the 25 MB check).

## Sensitive data

The EIN is masked by default (Reveal to see it). It is left out of JSON exports unless you pick "Export including tax
ID", is removed from holder portal snapshots, and is never written to a log.

## Limits

Extraction is pattern-based and written for English documents in the common forms, so poor scans or unusual wording
produce fewer or lower-confidence fields; always check against the sentence shown. Consent grants carry no vesting
terms. The 83(b) filing date is taken from the signed date.
