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
| STOCK_CLASS | share class (authorized, price, liquidation preference, conversion ratio) |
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
| TX_STOCK_REPURCHASE (restricted stock) | `repurchase` |
| TX_CONVERTIBLE_CONVERSION | `safe_convert` |
| TX_*_RETRACTION | the retracted issuance is not imported |
| TX_STOCK_PLAN_POOL_ADJUSTMENT | `pool` entry (the difference from the previous reserve) |
| TX_STOCK_CLASS_AUTHORIZED_SHARES_ADJUSTMENT, TX_STOCK_CLASS_CONVERSION_RATIO_ADJUSTMENT | class field, latest value |
| TX_VESTING_START | vesting start date of the security |

Every entry keeps `origin: { format: 'ocf', id, object_type }`. (The field is `origin`, not `source`, because
`source` already holds the certificate source text the ledger uses, for example "SAFE conversion".) Dates are copied as
written (`YYYY-MM-DD`); an ISO date-time keeps its date part and invalid dates are skipped.

## What is skipped (never guessed)

Stock splits, company-wide authorized adjustments, stock-to-stock conversion (and the securities it produces),
partial cancellations and partial conversions, event or date based vesting, vesting acceleration, standalone returns to
the pool, transfers of options or SAFEs, convertibles with other mechanisms, stock issuances with no known class or
holder, acceptances, stakeholder change events, documents, financings, legend templates, unknown types. Grants whose
vesting terms are not a plain cliff-then-monthly schedule are skipped; the same terms on stock are imported as fully
vested with a warning. Each skip is listed with its reason.

## Reconciliation

The expected figures are worked out from the OCF alone (its quantities, reserves and unit counts): stock per holder and
class, units outstanding per holder, SAFE money per holder, unused plan reserve and fully diluted shares. They are
compared with the cap table the ledger derives from the converted records at the file's latest date. Any difference is
highlighted by holder; a skipped split, for example, shows up as the holder's missing shares.
