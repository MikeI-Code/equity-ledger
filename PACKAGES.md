# Document packages

**Documents > Packages** gathers company documents into one zip for someone: an attorney, an investor, an auditor. It
also keeps a record of what was sent to whom. The old Data room is now a preset of Packages ("Investor data room").

Code: `app/src/packages.js` (pure: build, manifest, records, roles), `packageSources.js` (the catalog),
`packagesUi.js` (the page), `app/api/_lib/accounts/packageShares.js` and `packagesPublic.js` (share links, server mode).
Tests: `app/src/packages.test.js`.

## What you can put in a package

| Source | Items | In the zip |
| --- | --- | --- |
| Generated documents | certificates, grant notices, SAFE and note terms, board and written consents, your agreements, founder stock packets, investor updates, ownership summary, funding history, incumbency | HTML (print or save as PDF) |
| Uploaded originals | files from Documents > Import a document | the original bytes, unchanged |
| Signed documents | the signed PDF and certificate of completion of each completed e-signature | the PDF bytes, unchanged |
| Signed documents (imported) | envelopes imported from another SignuDoc instance, with their certificates ([SIGNED-IMPORT.md](SIGNED-IMPORT.md)); one that did not verify says so in its title | the PDF bytes, unchanged |
| Reports | ownership table, transaction ledger, stakeholder list | CSV |
| OCF export | the Open Cap Table export | JSON |
| Valuation reports | draft reports of saved valuation runs | HTML |

Quick filters: by stakeholder, by round or financing, corporate formation, all signed documents, by source, and a title search.
Presets: Investor data room, Corporate formation, All signed documents, or start empty.

## The zip

- `00 - Index.html`: a printable index with the recipient, purpose, who prepared it, and each file with its SHA-256.
- `index.csv`: the same list as a spreadsheet. Text that starts with `=`, `+`, `-` or `@` is prefixed so it is not read as a formula.
- `manifest.json`: package id, package name, company, who prepared it and when (UTC), recipient, purpose, whether the EIN is
  included, and every file with `path`, `title`, `source`, `sourceRef`, `date`, `mime`, `size` and `sha256`, plus anything left out and why.
  It cannot list its own hash.
- `NN - Title.ext`: the documents, numbered in order (three digits from 100 files). Titles are cleaned for file names.

The hash of each file is the SHA-256 of the bytes as they are in the zip. For originals that equals the hash of the
stored file. Generated documents are made from your records at the time you build, so building again can give different bytes.
No PDF library is added: generated documents stay HTML.

## Records and the disclosure history

A package is saved in the company data (`data.packages`): name, recipient name, email and note, purpose, the items with
hashes after a build, who created it and when, and a log. Each download and each share link creation or revocation is a log
entry (time, user, number of files, zip hash). The Packages page lists them as the disclosure history. Deleting a package
deletes its record; share links already made keep working until revoked or expired.

## The EIN

The company EIN is left out unless "Include the company tax ID (EIN)" is ticked, as in the valuation package. Generated
documents are made from data without the EIN, and any remaining EIN-shaped text is replaced with `[EIN omitted]`. Uploaded
documents of type EIN notice or EIN verification are not added unless the box is ticked. Other originals and signed PDFs are
never edited, so an original that mentions the EIN elsewhere is included as it is: check what you choose.

## Who can do what

Only owners and admins can create, edit, download, share or delete packages (and create or revoke links). Viewers can read the
disclosure history. Holder portal users are not company members and have no access to this feature or its data; package records
are not part of portal snapshots. The server checks the role on every share route.

## Data room migration

Saved data rooms (`data.dataRooms`: `{id, name, items: ['ownership', 'rounds', 'incumbency', 'safe:<id>', 'doc:<id>'], created}`) are converted in place
when the company is loaded: each becomes a package of the Investor data room preset with the same id, name and date, items
`gen:<old key>`, no recipient and EIN off, and `dataRooms` is removed. It runs once; a package with the same id is never
overwritten. An item whose document no longer exists is reported when you build. The old combined printable page is still
available as "Open as one printable page".

## Share links (server mode)

Run `server/migrations/007_package_shares.sql` (`npm run migrate`). In the package menu choose "Create a share link":
the browser builds the zip and uploads it; you get a link `/p/<token>` once.

- **Token.** 32 random bytes, base64url. Only its SHA-256 is stored. It is shown once, to the creator, and is never put in the audit log.
- **Per recipient.** One link per recipient and package, with its own expiry and log.
- **Expiry.** 14 days by default, 1 to 90. Expired links give the same "not available" page as unknown ones.
- **Revocation.** Owners and admins can revoke at once; the stored zip is deleted.
- **Storage.** The zip and its description (package name, company name, file names, sizes, hashes) are AES-256-GCM ciphertexts with
  the company and share id as associated data. They are decrypted only to answer a request with a valid, live token.
- **Public route.** `GET /p/<token>` shows a plain page; `GET /p/<token>/download` returns the zip. Nothing else is served, and it
  reads only the one share row: no other company data, no account emails, not even the recipient's email. Responses are `no-store`,
  `no-referrer`, `noindex`, with a locked-down content security policy.
- **Rate limits.** Per address (from `X-Forwarded-For`, else the proxy's header): 60 requests per 10 minutes, and 10 wrong tokens per
  10 minutes lock that address out for the window. The limits are in memory, so they reset on restart and are per process.
- **Downloads at once.** Two per address and four in all, because each holds the zip in memory while it is sent. Others are asked to
  try again in a minute, and a download that is not being taken for a minute is ended.
- **Log.** Each view and download records time, address and browser. HEAD requests (link previews) are not logged. Only owners and admins can read the log.
- **Size.** Up to 150 MB per package.

### Reach: tailnet only by default

The example deployment (`deploy/ibm/`) serves the app only inside the tailnet. So by default a share link reaches only
people on that tailnet. To let someone outside open links, the operator must expose the `/p/` path alone, for example with a
reverse proxy on a public name that forwards only `/p/` to `127.0.0.1:8080` and answers 404 for every other path:

```
location /p/ { proxy_pass http://127.0.0.1:8080; proxy_set_header X-Forwarded-For $remote_addr; }
location / { return 404; }
```

Do not publish the whole app port (for example with `tailscale funnel` on it): that would expose sign-in and the account API.
Set `PACKAGE_LINK_ORIGIN` (for example `https://share.example.com`) so created links use that public origin; otherwise the first `APP_ORIGIN` is used.
This repository does not change the deployment.

## Limits

- Share links need the bundled server (`serve.mjs` or the dev bridge); a Vercel-style deployment has no `/p/` route.
- Anyone with a live link can download; there is no password and no per-download cap. Treat the link like the documents.
- A signed document or original that you choose is included whole, whatever it contains.
- Generated documents are drafts from the records; signed documents govern.
