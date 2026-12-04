# Importing signed envelopes from another SignuDoc instance

Equity Ledger is the system of record. A company may have signed documents on a SignuDoc instance that is not the one this
app is connected to (see [SIGNING.md](SIGNING.md) for the connected one). This importer brings completed envelopes
across: the signed PDF and its certificate are verified, stored unchanged with where they came from, and offered in
Packages. Nothing reaches the ledger until an owner or admin reviews and accepts it.

Owners and admins can import. Viewers can read and download imports that have been accepted.

## What SignuDoc actually produces

This was designed from SignuDoc's own source and API docs (`signudoc/docs/api.md` and its finalize, verify and download
code), not from assumptions.

- **A completed envelope has two files, both PDFs**: the signed PDF (downloaded as `<title> - signed.pdf`) and the
  certificate of completion (`<title> - certificate.pdf`). Both carry a PAdES digital seal. There is **no zip or bundle
  export**, so a zip is simply a folder of these files, which the importer accepts.
- **The certificate is drawn text, not metadata.** It reads "SignuDoc Certificate of Completion" and prints
  `Envelope ID:`, `Document title:`, `Source PDF:`, `Source document hash:`,
  **`Signed document SHA-256:`**, `Audit trail fingerprint (SHA-256):`, `Status:` and `Completed at:` (UTC), then each
  signer as `N. Name <email> | Signed at <UTC>` with a `Signed from IP <ip>` line, then approvals, copy recipients and audit
  events. The signed-document SHA-256 is the SHA-256 of the exact signed PDF bytes.
- **A recipient copy of the certificate redacts signer emails and IP addresses.** The importer reads it and says so.
- **The certificate does not name the SignuDoc install.** For uploaded files the source instance is whatever the person
  types (optional); a pull records the address it used.
- **The API** (`/api/v1`, `Authorization: Bearer sdk_...`) has read endpoints for the key (`GET /me`), the list of envelopes
  (`GET /envelopes?status=completed`, cursor paged), one envelope, its audit events and its two files. A key acts as the
  administrator who made it, so it only sees that administrator's envelopes. A read-only key is enough.

## Two ways in

**Upload (Documents, Import signed envelopes, From files).** Choose PDFs, optional envelope JSON, or zips. Zips are opened
in the browser with size and count limits. A certificate is paired with the signed PDF whose hash it prints, whatever the
files are called; leftovers are paired by file name. A certificate with no signed PDF is reported, not guessed. Optionally
type the address of the instance they came from.

**Pull (server mode, Pull from another instance).** An owner or admin enters the instance address and an API key. The app
lists the completed envelopes, marks the ones already imported, and fetches the ones ticked. The key is used for that
session only: it is held in memory in the open window, sent with each request, never stored, logged or audited, and dropped
when the window closes. (Saved, encrypted connections are not built.) The pull runs on the server, through the bridge.

## Verification

For each envelope, the importer:

1. computes the SHA-256 of the original signed PDF bytes;
2. reads the certificate and compares that hash with the one it prints;
3. when the API's JSON is available (a pull), also checks the envelope id and completion time agree;
4. notes whether a PAdES seal is present.

| Status | Meaning |
| --- | --- |
| Verified | the file's hash equals the certificate's |
| Hash mismatch | the file differs from what the certificate says was signed, or the envelope ids disagree. Flagged and left out by default |
| No certificate | none was supplied. Nothing to check against |
| Certificate not recognised | not a completed SignuDoc certificate, or it prints no hash |

Anything other than Verified is shown plainly, left unticked, and needs an explicit confirmation to use. It is then kept
with that status, which also shows in Packages (and the item is not counted as a signed document).

The server repeats the whole verification itself when it stages an upload; the status in the stored record is the server's,
not the browser's. A request that claims "verified" changes nothing.

## Review, reconciliation and what is proposed

The signed PDF's text is classified with the **existing document import classifier** (`docTypes.js`) and its proposals use
the existing review step (`docApply.js`); there is no second classifier. Each envelope is placed in one category:

- **New**: nothing on record yet. Verified and ready to apply.
- **Matched**: the proposed ledger entry already exists (it is linked, not added again), or the signers are already
  stakeholders.
- **Conflict**: a proposed change contradicts what is on record.
- **Duplicate**: already imported (same source and envelope id, or the same signed-file hash), or repeated in the batch.
  Skipped with a notice naming what it matches.
- **Unverified**: see above.

A bulk import shows these counts first (envelopes, new, matched, conflicts, duplicates, unverified with the mismatch count),
then a row per envelope with details: verification checks, both hashes, provenance, signers (name, email, time, IP), the
stakeholders and ledger entries it would link to, and the proposed changes with their checkboxes.

- **Server mode:** each envelope is uploaded, the server verifies and de-duplicates it, and the batch becomes one pending
  import (kind `signed`) under Companies, Pending imports. An owner or admin reviews the reconciliation again against the
  data as it is then, ticks what to keep and what to apply, and accepts. Accept files the ticked originals and applies the
  ticked changes; unticked ones are deleted. Discard deletes everything staged.
- **Browser-only mode:** there is no pending store, so the review is the confirmation: filing and applying happen together
  after a confirm dialog, in IndexedDB.

Linking is recorded in `data.signedLinks` (`importId`, `envelopeId`, `kind` stakeholder or ledger, `refId`). New ledger
entries carry `importedFrom: <import id>`. Linked stakeholders make the document appear in the Packages "by stakeholder"
filter.

## Storage and provenance (migration 008)

`app/server/migrations/008_signed_imports.sql` adds `signed_imports`, one row per envelope:

- the signed PDF, the certificate and a JSON record are each their own **AES-256-GCM ciphertext per company**, like
  `company_documents`, with the company id and `signed-import:<id>:<signed|certificate|record>` in the associated data, so
  a ciphertext cannot be copied onto another row or company;
- the originals are the **bytes as received**: never re-rendered, never re-encoded, never rewritten. Once an envelope is
  staged its files are immutable (a second write gets 409);
- the record keeps provenance: source address, envelope id, SHA-256 of both files, hash printed in the certificate,
  verification checks, signers, audit events (when pulled), the importer's email and the time, and whether it was uploaded
  or pulled. The importer and time come from the session and the server clock, never from the request;
- two unique indexes (company + source key, company + signed-file hash) make a re-import a skip even under a race. The
  source key is a hash of the source address and envelope id, so the table holds no readable address or id.

Browser-only mode stores the same bytes and record in IndexedDB beside uploaded documents.

## Packages

Each filed import adds two items to the package catalog: the signed PDF and the certificate of completion, group "Signed
documents (imported)", titled with where it came from, with the verification label if it is not verified. Their bytes
go into the zip unchanged and the manifest lists their SHA-256. See [PACKAGES.md](PACKAGES.md).

## Security design

- **Roles.** Every write and every pull needs an owner or admin of that company (checked on the server). A viewer sees only
  accepted imports. Staged ones are invisible to viewers (404). A non-member gets 404. All state-changing calls are
  Origin-checked like the rest of the account API. Ids are minted by the server, so a client cannot point at another
  company's row.
- **SSRF.** The address is typed by a person, so it is untrusted:
  - https only. `http://` and private addresses need the operator to set `SIGNED_IMPORT_ALLOW_PRIVATE_URLS=1` (the same idea
    as SignuDoc's `WEBHOOK_ALLOW_PRIVATE_URLS`);
  - no user name or password in the address; port 443 only (unless the flag is set); only the origin is used, so a typed path
    never reaches the request;
  - loopback, private, link-local (including the cloud metadata address), carrier-grade NAT, multicast and reserved ranges
    are refused for IPv4, IPv6 and IPv4-mapped IPv6, and numeric tricks such as `2130706433` or `0x7f000001`;
  - the name is resolved, and **every** address it resolves to must be public; the request is then made to the address that
    was checked (the lookup is pinned), so DNS rebinding cannot swap it afterwards;
  - redirects are never followed; each request has a timeout and a size cap (2 MB JSON, 25 MB PDF);
  - a remote error body is never echoed to the browser.
- **Read-only.** The client can only issue GET, only to five documented read paths (key check, list, one envelope, its events,
  its two files), and an envelope id is validated before it is placed in a path. There is no code path that sends, voids,
  reminds or deletes at the source. The list asks for `status=completed` only.
- **The API key** is checked for shape (`sdk_...`), used for the call, and dropped: not stored, not in errors, not in the audit
  log (which records the operation, the source origin and the envelope id). The pull route is rate limited per user.
- **Untrusted files.** PDFs are checked by their header, capped at 25 MB, and only read for text (no scripts run). Zip
  entries are capped by size and count. Text read from the PDF is capped before it is stored.
- **Trust.** A matching hash proves the file is the one the certificate describes and that it was not altered since. It does
  not prove the certificate itself is genuine; see limitations.

## Operator settings

| Setting | Effect |
| --- | --- |
| `SIGNED_IMPORT_ALLOW_PRIVATE_URLS=1` | allow `http://`, private addresses and other ports for pulls (for a SignuDoc on your own network). Off by default |
| `DATA_ENCRYPTION_KEY` | as for the rest of the account store; the originals are encrypted with it |

Run `npm run migrate` to apply migration 008 before using server mode.

## Limits

- 25 MB per file, 400 files and 400 MB per upload, 200 envelopes per staged batch, 500 imported documents per company.
- A signed PDF with no text layer is read with in-browser text recognition (slower). On the server the text layer only is
  read; the browser sends the text it read.

## Known limitations

- **The PAdES digital seal is not validated.** Its presence is reported; verifying it needs a signature-validation library
  and trust anchors. The check is the certificate's printed SHA-256.
- **The audit-trail fingerprint is not recomputed.** SignuDoc's fingerprint covers fields (such as the user agent) that its
  API does not return, so it cannot be reproduced from a pull. The fingerprint is stored as printed.
- **A hash match is consistency, not authenticity.** Someone who could alter the PDF could also produce a new certificate that
  prints the new hash. For high stakes, check the envelope on its source instance's `/verify` page, which can be done with
  the same files.
- **No saved connections.** The API key is session-only.
- **Filed imports cannot be deleted** from the app (no delete route), which is deliberate for a system of record. A company
  deletion removes them.
- Only completed envelopes. Declined, voided and in-progress envelopes are refused.
- Imported documents proposed to the ledger go through the existing classifier, which covers the document types listed in
  [IMPORT.md](IMPORT.md); anything else is filed with its text and no proposals.
