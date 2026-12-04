# Formation record import

Brings the export of a company formation service into the record: the formation record (JSON) and the document set.
Open **Documents, Import a formation record** (or the command palette), or let an assistant stage the record with
`stage_formation_record` ([MCP.md](MCP.md)). Owners and admins only. Nothing is applied until a person reviews and presses
the button; ledger changes and conflicts ask a second time.

The user interface says "formation service export". The input is read as the "Atlas-style" shape described below; other
shapes are refused with a plain message, not guessed at.

## The record

```
{ application: { id, status, submitted_at (Unix seconds), created,
    company: { legal_name, incorporation_state, type: 'c_corp' | 'llc', address {}, description, url, phone },
    equity: { number_of_shares, equity_pool_percentage, total_units },
    founders: [{ first_name, last_name, email, board_member, officer_roles[], ownership_percentage, shares, title,
                 vesting: { cliff_months, duration_months, start: { type, date } }, date_of_birth, phone, address }],
    documents: [{ name, url }] } }
```

`{application}`, the bare application, and `{data: {application}}` are all accepted. A record is read by an allow-list, so
unknown keys are ignored, and it is refused (with every problem listed) for a missing legal name, fractional or negative
shares, a cliff longer than the vesting period, a founder listed twice, and similar mistakes. Ownership percentages that do
not add up to 100 are a warning.

### What is never read

`date_of_birth`, every `phone`, the founders' `address`, the download `url`s and the company description are dropped at
parse time. Of a document URL only the `file_...` id is kept. The same function runs in the browser, in the MCP tools and
again on the server for a staged record (which is also refused if it still has a `date_of_birth` or `phone` key). Tests
use sentinel values to prove they never reach company data, a pending import, MCP output or an export.

## What the record proposes

| Record | Proposal |
|---|---|
| Legal name, state, type, address, website | Company profile items (state names are expanded: DE is Delaware; "C Corp" and "C corporation" are the same) |
| `submitted_at` | Incorporation date, in **UTC** (`2024-12-31T23:59:59Z` is `2024-12-31` in every time zone); editable in the review |
| `number_of_shares` | Authorized shares on the common class (a conflict is flagged when it differs) |
| Founders | Stakeholders (relationship founder, with email) |
| Officer roles | Signatories with titles (for example "CEO and President") |
| `board_member` | A director seat |
| Founder shares and vesting | An issuance dated on the incorporation date, with months, cliff and a start (the record's start date, otherwise the incorporation date). The price is not in the record: it is $0 and said to be so |
| `equity_pool_percentage` | An option pool proposal, **off by default**, flagged "Confirm the board adopted it". Sized as the percentage of fully diluted shares (founders' shares times p / (1 - p), so 10% with 8,000,000 founder shares is 888,889). The size is editable. Needs an equity plan, which is proposed too |

An LLC gets the profile and people only, with a warning.

### Reconciling with the ledger

If an issuance to the same holder (name, ignoring case and spacing) for the same number of shares already exists, no
duplicate is proposed. If its vesting differs, a **vesting update** is proposed and the difference is shown:
`ledger: no vesting / record: 48 months, 12-month cliff from 2024-12-31`. Identical terms are "already on record". Different
terms are a conflict, off by default. The same holder with a different share count is a flagged conflict, not an update.

The ledger is append-only, so a vesting update is a new `vesting_amend` entry that names the issuance (as `safe_amend`
does for SAFEs); the original entry is untouched and the terms apply from the entry's date. It shows as "Vesting terms
recorded". Known limitation: the OCF export does not carry a `vesting_amend` entry as an event; the amended terms are in
the derived certificate only.

### Acceleration from the purchase agreement

The formation record carries no acceleration, but a founder's stock purchase agreement (RSPA) often does. The reader
looks for the sentence that ties a change in control to the repurchase option lapsing or the shares vesting, and reads
from it: **double trigger** (it also names a termination without Cause or for Good Reason) or **single trigger**; the
**percent** ("as to 100%", "all"); the **window** after and before the change in control ("12 months following", "one
month before", years are converted); and which terminations it names. The sentence is kept as the source and quoted in
the proposal. Fields: `accelerationType`, `accelerationPct`, `accelerationAfterMonths`, `accelerationBeforeMonths`,
`accelerationTriggers`, `accelerationClause`.

When the review has read an agreement with such a clause, the vesting update for that founder carries the terms (the
same fields and meaning as an award grant): as part of the `vesting_amend` entry when the schedule changes, as a
`vesting_amend` with only the acceleration fields when the schedule already matches, and with a new founder issuance.
Terms already on the ledger are "already on record"; different terms are a conflict, off by default. Nothing is guessed:
a double trigger whose window after the sale cannot be read is reported and not proposed, an unstated percent is read as
100% with a warning, an unstated window before the sale is 0, and a clause that names only one of the two terminations
is flagged because the ledger treats without cause and good reason alike. Only the review screen has the documents, so
the account server and `stage_formation_record` (which see the record alone) propose no acceleration.

## The document set

Choose files, a zip (or a zip inside a zip, up to three levels), or a whole folder; a folder can also be dropped. The
service's zip has subfolders such as `Incorporation/`, `Ownership/` and `Tax ID/`.

- Entries are read at any depth. Directory entries, `__MACOSX/`, dotfiles, `Thumbs.db`, Office temp files and anything that
  is not a PDF or an image are ignored (and listed as ignored). A JSON file found in the upload is offered as the record.
- The relative path and the chain of containers (`download.zip > Documents.zip`) are kept as provenance. The folder name is
  only a weak hint.
- Dedupe is by SHA-256: the same file arriving inside the zip and loose is kept once with every path it came by, and a file
  already filed with the company is skipped.
- Limits: 25 MB per file, 400 files, 400 MB in total (and at most 300 documents staged at once). Corrupt zips are reported, not thrown.

### Matching to the record

For each file, in order: an identical normalised name (case, punctuation, " (1)", "copy", numbering ignored); the same kind
and the same person ("RSPA - Maren Holt.pdf", "maren_rspa.pdf"); a clear similar-words match; then what the document says
(its type from the classifier and the person it names). Each record entry is taken by one file. Ambiguous files are left
for you to choose; matches made from similar words or from the text say so and ask for a check.

### Types and fields

Ten document types were added to the importer, beside the CP 575 (EIN notice) that already existed: SS-4, Form 8821,
CIIAA, indemnification agreement, incorporator consent, secretary certificate, joint escrow instructions, stock assignment
separate from certificate, stock certificate, and proof of 83(b) filing. The types and what is read from each (parties,
shares, price, dates, tracking number) are in `docTypes.js`. The Social Security number or taxpayer ID on a tax form is
never read. The EIN is masked until you choose to show it.

Originals are stored unchanged, encrypted per company, through the existing document store, linked to the stakeholder (and
the issuance) when the filename or text names a founder. A staged import's documents are held with status `pending`
(hidden from lists and packages) until the import is accepted, and deleted if it is discarded.

## The checklist

Each line is **✓** (found and consistent), **✗** (missing or inconsistent) or **?** (could not be determined). It says what
was found, never whether a document is legally sufficient; a note at the top says so.

- Shares: the RSPA, the stock certificate, the board action, the 83(b) and the ledger are compared per founder. Price: RSPA,
  board action, 83(b).
- 83(b): present, proof of filing present, and filed within 30 days of the purchase. The purchase date is the RSPA date,
  otherwise the 83(b) transfer date. The filing date is the proof's mailing date, then its delivery date (decisive only if
  within 30 days), then the signing date (which is only "?"). Day 30 is inside, day 31 is outside; a date before the
  purchase is "?".
- Both versions of the certificate of incorporation (approved and signed) present, and the filing date against the
  incorporation date.
- Bylaws, tax documents (CP 575 and SS-4), and the corporate actions are present.
- Option pool: the board action names a plan or a reserve, and it matches the proposed size ("?" when there is no board
  action or it has no readable text).
- Ledger: vesting differences, and founders not yet on the ledger.
- Acceleration: the RSPA's acceleration terms against the ledger's, per founder. Shown only when the agreement has a clause
  or the ledger has terms. ✓ they agree; ✗ they differ, or the ledger has terms the agreement does not show; ? the clause
  could not be fully read (no window), the issuance has no vesting on the ledger yet, or the agreement has no readable text.
- Missing documents are listed, saying which are in the record.

## Server and security

- `POST /companies/:id/formation-imports/stage` (owner or admin; viewers 403, non-members 404). The browser stores the
  documents as `pending`, then stages the minimised record and the document list as a pending import of kind `formation`
  (encrypted, AAD `company:<id>|mcp-import:<id>`). The server parses the record again.
- Accepting files the documents; discarding deletes them. Both are audited (`formation_import.staged`, `.filed`,
  `.discarded`).
- `stage_formation_record` stages the record only. It never applies anything and has no documents.
- No SQL migration: it reuses document storage and pending imports. Browser-only mode applies and files directly after the
  review.

## Not done

- **Pulling the documents from the provider's Files API.** Not implemented. The API shape could not be verified from here,
  and correctness of the core mattered more. The `file_...` id in each document URL is kept so a fetch by id can be added
  later in an isolated, allow-listed module like `signedPull.js`.
- Scanned pages are matched by file name unless "read scanned pages with text recognition" is ticked (slow).
- Extractors read the common layouts; always compare against the documents.
