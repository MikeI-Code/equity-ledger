# Holder portal

A stakeholder (employee, investor, founder, advisor) signs in at `portal.html` and sees only their own
holdings: certificates, awards with vesting and next vest, exercisable amount and cost, SAFEs, ownership %,
documents, signature requests ("Sign here"), 83(b) status and a task list. They can accept an invite, set
a password, turn on two-step sign-in, answer an offer, ask to exercise or cash out, report a payment, send files
and name beneficiaries. Depending on what an administrator allows, they also see a value view and part or all of
the cap table (see "What holders and investors see"). Nothing else is writable.

The cap table itself still lives in the admin's browser. The portal works from **snapshots** the admin
publishes: one small JSON document per holder, computed in the browser by `holderSnapshot()` in
`app/src/portal.js`.

```
admin browser                                  server (app/api, app/server)                 holder browser
src/portalAdmin.js --Bearer PORTAL_ADMIN_TOKEN--> /api/portal/publish   (one snapshot per holder)
                                                  /api/portal/invites   (one-time link, 7 days)
                                                  /api/portal/requests  (list, decide)
                                                         store: JSON file (dev) | Postgres (prod)
                                                  /api/portal/login, /me, /requests  <--cookie-- portal.html + src/portalMain.js
```

## Files

| File | Role |
| --- | --- |
| `app/src/portal.js` | `holderSnapshot(data, holderId, asOf)` (pure), `snapshotsForPublish`. Admin bundle only. |
| `app/src/portalAdmin.js` | Admin actions and HTML: invite, publish, revoke, list / approve / decline requests. |
| `app/src/portalView.js`, `app/src/portalMain.js`, `app/portal.html` | Holder page. Imports no admin code; vite builds it as a separate entry. |
| `app/api/_lib/portal.js` | HTTP routes: `handlePortal(Request, env)`. |
| `app/api/_lib/portal/service.js` | Invites, accounts, sessions, lockout, two-step, the simple exercise request. |
| `app/api/_lib/portal/requests.js`, `requestRoutes.js` | Exercise and cash-out: terms, approval, payment, deadline, completion. |
| `app/src/exerciseTerms.js` | Shared rules: settings, deadlines, early exercise, cash-out eligibility, tax estimate. |
| `app/src/exercisePages.js`, `exerciseFlow.js` | The admin's **Exercises & cash-outs** page and recording a confirmed request. |
| `app/src/exercisePortalView.js`, `exercisePortal.js` | The holder's forms for asking, signing and paying. |
| `app/api/_lib/portal/store.js` | Store interface with `MemoryStore`, `JsonFileStore`, `PgStore`. |
| `app/api/_lib/portal/crypto.js` | scrypt, SHA-256, random tokens. |
| `app/src/holderValue.js`, `holderPublish.js` | Value view figures; what is added to a snapshot for them and for downloads. |
| `app/src/holderExtrasView.js`, `holderExtrasMain.js` | The holder page's value view, downloads, cap table and beneficiaries. |
| `app/src/holderAccessPages.js` | The administrator's Holder views page. |
| `app/api/_lib/portal/capTableView.js`, `beneficiaries.js`, `holderRoutes.js` | Cap table levels and beneficiaries on the server. |
| `app/api/portal/[...path].js` | Vercel function. |
| `app/server/dev-bridge.mjs` | Local server; now serves `/api/sign/*` and `/api/portal/*`. |
| `app/server/migrations/001_portal.sql`, `app/server/migrate.mjs` | Postgres schema and runner. |
| `app/server/public-portal.mjs` | The portal alone on its own port, for a public address. |
| `app/src/portal.test.js`, `app/src/publicPortal.test.js` | Tests (part of `npm test`). |

## Setup

1. **Pick storage.**
   - Local dev: nothing to do. Data goes to `app/server/.portal-data.json` (mode 0600, git-ignored).
   - Production: create a Postgres database (Neon, Supabase, RDS), set `DATABASE_URL`, then run
     `cd app && DATABASE_URL=... npm run migrate`. Without `DATABASE_URL` the server refuses to start the
     portal on Vercel (or when `NODE_ENV=production`) unless `PORTAL_ALLOW_FILE_STORE=1`.
2. **Set `PORTAL_ADMIN_TOKEN`** to a long random string (at least 16 characters; `openssl rand -base64 32`).
3. **Set `APP_ORIGIN`** to the public origin of the app (as for signing), for example `https://equity.example.com`.
   Invite links are built from it (or from `PORTAL_URL`).
4. For "Sign here", set the `SIGNUDOC_*` variables exactly as in `SIGNING.md`. Embedded delivery must be
   chosen when the document is sent.
5. Local: `npm run bridge` (reads `app/.env.local`) and `npm run dev`; open `http://localhost:5173/portal.html`.
   Cookies are `Secure`; browsers accept that on `localhost`. For plain-http on another host set
   `PORTAL_DEV_COOKIES=1`.

### Environment variables

| Variable | Needed | Meaning |
| --- | --- | --- |
| `PORTAL_ADMIN_TOKEN` | yes | Bearer token for the admin routes (publish, invites, revoke, requests). Unset or under 16 characters: those routes return 503. |
| `DATABASE_URL` | production | Postgres connection string. Also `PGSSLMODE=disable` for a local database without TLS. |
| `PORTAL_DATA_FILE` | no | Path of the JSON store (dev). |
| `PORTAL_ALLOW_FILE_STORE` | no | `1` allows the JSON store in production (single instance only, not on Vercel). |
| `APP_ORIGIN` / `PORTAL_URL` | yes | Allowed origins and the base of invite links. |
| `PORTAL_REQUIRE_TWO_STEP` | no | `1`: holders must set up two-step sign-in before they see anything, and cannot turn it off. Recommended for a public portal. |
| `PORTAL_PUBLIC_PORT` | no | Also serve the holder portal alone on this local port, for a public address (below). Needs an `https` `PORTAL_URL`. |
| `PORTAL_DEV_COOKIES` | no | `1` drops the `Secure` cookie flag (plain-http dev only). |
| `SIGNUDOC_URL`, `SIGNUDOC_API_KEY` | for signing | Same as the signing bridge. |

## What holders and investors see

Administrators set this under **Documents > Holder views** (`src/holderAccessPages.js`).

### Value view

Off until a price range is saved. The range is kept with the company (`holderValueView: {min, max}`) and reaches
holders when you publish; unticking it and publishing again removes it. Holders move a slider, or type a price per
common share, and see units, value, exercise cost and gain before tax for each award, and the units and value of the
shares they own (no gain is shown for those: what was paid for them is not taken off), vested and not yet vested apart,
and in total. The headline figure is the value after exercise cost, before tax: the shares plus the gain on awards,
which is the statement's figure. It is labelled as an illustration and not a valuation.

- The figures are those of the equity statement at the same price, as of the publish date (`src/holderValue.js`).
  Each line is rounded as the statement rounds it; the unvested part is the total less the vested part.
- Preferred shares count as the common they convert into. An award below water shows no gain.
- "Exercise cost" for stock appreciation rights is the base price total, as on the statement; the page says the holder
  pays nothing. Phantom units are listed apart and are not in the totals.

### Investor figures and downloads

The holder sees the amount paid in (recorded share prices plus SAFEs and notes not yet converted, the same rule as
the top investors list) and can download their equity statement and their certificates. These are made when you
publish, by the same code that prints them for you, and travel inside their own snapshot; the statement includes the
last preferred price, as yours does. A certificate offered and not yet accepted is not included. Past about 600,000
characters of documents, the oldest certificates are left out and the page says how many.

### Cap table access

A level per person, **own** unless you choose otherwise. It is applied by the server on every request, so a change
takes effect the next time the person opens or refreshes their page, with no publishing.

| Level | The person receives |
| --- | --- |
| none | Their own holdings. No percentages and no company totals. |
| own | Their holdings and their own percentages. |
| summary | Also totals by share class, awards and the unissued pool. No names or counts of people. |
| full | Also every holder by name, with shares by class, awards and percentage. No contacts, ids or amounts paid. |

Summary and full are built from the company's current record, so they include entries you have not published. They
need company accounts (the shared admin token cannot set them). If the server cannot read someone's level it shows
them **none**. Removing someone's access sets them back to own. A file already downloaded or a page already open
cannot be called back.

### Beneficiaries

Optional, entered only by the holder: up to 20 people with name, relationship, contact and share. Shares must add up
to 100 percent (two decimals). Social Security numbers are refused. Stored encrypted per company and person
(`portal_beneficiaries`, migration `020_holder_views.sql`, `DATA_ENCRYPTION_KEY`), so they need company accounts.

- **Export (CSV)** under Holder views is for a signed-in owner or admin. Cells that a spreadsheet would run as a
  formula are written as text.
- Every read is recorded in the audit log (holder's own reads and each export), as are saves and level changes, with
  ids and counts only.
- Removing someone's access keeps what they named; deleting the company deletes it.

## Admin workflow

1. Open the admin portal page (see wiring below), paste `PORTAL_ADMIN_TOKEN` (kept in `sessionStorage`).
2. **Invite** a stakeholder who has an email and something to hold. You get a one-time link; send it to them.
   The holder's snapshot is published at the same time.
3. Whenever you record something new, press **Publish latest numbers** so holders see it.
   The holder's scale uses the snapshot's `asConverted` (their shares counted as the common they convert into) and
   `fullyDiluted`. A snapshot published before these were added shows the percentages but no scale or share total
   for someone who owns shares, until you publish again.
4. **Exercise requests** are handled on **Exercises & cash-outs** (below). Only a server without saved company
   records lists them on the portal page: there, Approve writes the `exercise` entry and republishes the holder, so
   check payment before approving. An approval whose entry was never saved is listed with **Record the exercise**.
5. **Revoke access** deletes the holder's sessions, account, pending invite and published snapshot.

A new invite for someone who already has an account doubles as a password reset (their two-step sign-in
stays on, the next step asks for their code, and old sessions end). For a holder who lost both their phone and their
backup codes, confirm who they are, then **Revoke access** and invite them again: that starts them afresh.

## Offering an award for acceptance

**Offers & approvals** in the admin app offers a grant to its holder with a last date to accept.

- The holder sees the terms in the portal and accepts or declines there. The server works the terms out from the
  company's saved records at that moment, never from the published snapshot, and refuses an answer when the terms
  changed since they were shown, the last day has passed or the offer was already answered. Offers therefore need
  company accounts with saved records. Browser-only and token-only setups show no offers in the portal.
- When signing is configured (`SIGNUDOC_URL`, `SIGNUDOC_API_KEY`) an ISO or NSO can be accepted only after the holder
  signed its grant notice. Send the notice from the offers page, then press **Publish latest numbers** if the page
  did not do it, so that "Sign" works for the holder. A notice created before a split, repricing or correction of the
  award does not count. Otherwise the holder types their name, and the record keeps the name, the time and the exact
  terms shown.
- The server does not write the ledger. The answer waits until an admin presses **Record answers** on the offers
  page, which writes one entry per answer, dated the day the holder answered. Pressing it again writes nothing more.
- An acceptance waiting to be recorded still holds its units: a save that would grant them away, or take them out of
  the plan, is refused until the answer is recorded or turned down with **Reject** on the same page. A rejected answer
  is not written to the ledger and the holder is not told. While the offer is still open they can answer again.
- An offer not answered by its last day is expired and its units are free again in the plan. Extend dates there, one
  at a time or for several awards at once. Old grants have no offer and count as accepted.
- **Reminders** and other messages go out only when a notification service on the server listens for them
  (`api/_lib/events.js`). The page says when nothing was sent.

Word templates marked for grant notices and option agreements are shown with the offer, and templates marked for
exercise agreements with exercise terms ([WORD-TEMPLATES.md](WORD-TEMPLATES.md)).

## Board approval

**Send to the board** on a draft set creates a consent listing its grants. When the directors have approved it, the
grants issued from the set record that consent. A grant can also be linked later, or given the date and a note of an
approval made elsewhere. A grant with neither shows "Not recorded"; nothing is blocked.

## Files sent in, and outside contributors

Signed-in stakeholders can send the company PDF, PNG and JPEG files (up to 20 MB each). People who hold nothing, such as
a lawyer or an accountant, can be invited under **Holder portal > Outside contributors**: they get the same sign-in, can
only send files, and see only what they sent.

- Files wait under **Documents > Documents to review**. Accepting copies a file into the company's documents; declining
  deletes it and shows the sender your reason. Neither changes the ledger. Files are not scanned for viruses.
- Files and their details are encrypted per company (`portal_uploads`, migration `009_portal_uploads.sql`). This needs the
  accounts backend; the shared admin token cannot review files.
- One person may have 25 files or 200 MB waiting. Removing someone's access keeps what they already sent.
- An accepted PDF has **Send for signature**: name the signers, click where each one signs, and it goes through SignuDoc
  (see SIGNING.md).

| Route | Who | What |
| --- | --- | --- |
| `POST /uploads` | signed-in person | the file as the body; name and note URL-encoded in `X-File-Name` and `X-File-Note` |
| `POST /uploads/:id/withdraw` | the sender | deletes a file that is still waiting |
| `POST /guests` | owner, admin | `{name, email}`: invite a contributor |
| `GET, POST /admin/rooms...` | owner, admin | deal rooms: files, folders, people (see Deal rooms) |
| `GET /rooms/:room/files/:file` | a member of that room | download one file; recorded |
| `GET /admin/uploads`, `GET /admin/uploads/:id/file`, `POST /admin/uploads/:id/decide` | owner, admin (account session) | list, download, `{decision: accepted or declined, note}` |


## Deal rooms

**Fundraising > Deal room** (server mode, owners and admins) shares folders of documents with people you invite.

- Files: PDF, Word, Excel, PowerPoint, CSV, text, PNG or JPEG, up to 50 MB each, 1 GB a room. Files with macros and older Office
  files are refused. A room keeps its own copy, so changing or deleting the original document does not change the room.
- "Add from your documents" marks documents that look like they show a tax ID, or whose text could not be read, and asks first.
  Files added from a computer are not checked.
- Someone new gets an invitation by email. Someone who already signs in to the portal keeps their account and password and only
  gains the room. The email never names the room or its files. If email is off or fails, the page shows the link to send.
- Members see only the rooms they are in, after two-step sign-in. Each download is recorded with the person and time before the
  file is sent. Files are downloads, so a copy already taken cannot be called back; there is no watermark.
- Ending someone's access, closing the room or removing a file works at once. Removing portal access takes the person out of every
  room. Removed files are deleted; the history stays.
- Encrypted per company in `deal_room_items` (migration `010_deal_rooms.sql`). Code: `app/api/_lib/portal/rooms.js`,
  `app/src/dealRooms.js`. Tests: `app/src/dealRooms.test.js` (also runs on Postgres with `DEAL_ROOM_TEST_DB`).

## Exercise and payment

This needs company accounts with saved records. The server checks every step against those records as they are at that
moment, not against the published snapshot. **The app records payments only. It never holds or moves money.**

Set up, on **Exercises & cash-outs**: the bank instructions, the days allowed to pay (default 30), whether net exercise
is offered and whether the shares kept back return to the plan, and, if you want the estimate to show withholding, the
rates to use. The app supplies no rates.

1. **Ask.** The holder chooses units, cash or net, and, where the plan or grant allows it, units not yet vested. The
   server shows the terms; the holder types their name to sign. The request keeps the name, the time and those terms.
2. **Approve or decline.** Approval is refused if the terms changed since they were signed (split, repricing,
   correction, new value per share for a net exercise), the window closed or the units are gone. **Approval writes
   nothing to the ledger.**
3. **Pay.** A cash exercise waits for payment until a last day: the company's number of days, or your date, never past
   the award's window or expiry. The holder sees the amount, a reference and the bank instructions, then reports their
   payment reference and date, with an optional receipt (it arrives on the Documents page like any file sent in).
4. **Confirm and issue.** When the money has arrived, give the date and press **Confirm payment and issue shares**.
   The entry is dated that day, saved, and only when the server finds it in the saved records is the request completed.
   The entry has one id per request, so pressing again after a failed save finishes it and never records it twice.
   A net exercise skips payment. Pressing confirm again checks the signed terms again. A save is refused if it records
   a request that was declined or cancelled, or whose confirmation was undone.
5. **Deadline.** A request still waiting for payment after its last day is cancelled (checked hourly by
   `server/serve.mjs`, and whenever the holder's page or your list is opened). One the holder reported as paid is never
   cancelled by the deadline: confirm it, or, if the money did not arrive, enter a new last day and press
   **Payment not received**. **Undo confirmation** takes back only your confirmation; the holder's report stays.
   If a departure recorded after approval closes the exercise window before the last day to pay, that day moves to the
   day the window closes (and moves back if the departure is corrected). Nobody is asked to pay after it.

Approvals, declines, confirmations, undone confirmations, cancellations and rejected offer answers are written to the
company's audit log, with ids only. A confirmation that was undone stays in the request's own history.

Bank instructions are part of the company's records, encrypted with its key. Everyone who can open the company's
records can read them. The portal sends them only to a signed-in holder who has an approved request waiting for
payment; they are not in snapshots, request rows, events or emails. Tell holders to check a changed account number
by a route they already know.

**Tax estimate.** For an NSO: the value above the price (from the current 409A value) and, with rates entered, the
withholding. For an ISO: the same spread with a note about the alternative minimum tax. It is labelled an estimate and
is not advice.

**Early exercise** gives restricted shares on the original vesting schedule. The holder is shown the 30-day 83(b)
deadline before signing and on the finished request. Only a request that takes units not yet vested counts as early.
The NSO estimate for such units assumes the election is filed.

## Cash-out

Enter a window (opening and closing day), a settlement price per share, the award types, and whether only people still
in service may ask. A unit pays the price less its exercise price (RSUs and phantom units: the price). The holder asks
and signs, you approve or decline, you pay through your bank, then **Record payout**: one `cash_out` entry cancels the
units and records the amount, date and reference. The holder can withdraw the request until you approve it; after that,
calling it off is yours to do.

## Email notifications (Amazon SES)

Off until all four are set: `EMAIL_FROM` (an address SES may send from), `SES_REGION`, `SES_ACCESS_KEY_ID` and
`SES_SECRET_ACCESS_KEY`. Give the key only `ses:SendEmail`, limited to that address. Optional: `EMAIL_REPLY_TO`, and
`EMAIL_APP_URL` for links to the app (otherwise the first `APP_ORIGIN`).

| When | Who is emailed |
| --- | --- |
| Someone sends in documents, or asks to exercise | the company's owners and admins |
| You accept or decline a document | the person who sent it |
| You answer an exercise request | the holder |

Emails name the person and the company and link to the page. They leave out file names, notes, share numbers and prices.
Events for the same reader within a minute go out as one email. If an email fails, the server logs it and the action
still succeeds; it is not retried (reminders, below, are). A company can switch these off, and switch on more kinds
(vesting, offers, exercise windows, statements, announcements, scheduled reports): see [NOTICES.md](NOTICES.md).

### Reminders

The server process (`server/serve.mjs`) checks shortly after it starts and then every hour. Run
`node server/migrate.mjs` first (`011_reminders.sql`). Code: `app/api/_lib/reminders.js`; tests:
`app/src/reminders.test.js` (also runs on Postgres with `REMINDERS_TEST_DB`, an empty, throwaway database that it wipes).

| When | Who is emailed |
| --- | --- |
| The waiting period of equity in waiting is over and nothing has been issued or drafted | owners and admins |
| Restricted shares, or a co-founder purchase not yet issued, have no 83(b) election recorded: when first seen, 14 and 3 days before the deadline | owners and admins |
| `BACKUP_MARKER_FILE` is missing or older than 30 hours (once a day), and when it recovers | owners of the first company |

- A reminder is not repeated once its send has succeeded (table `reminders_sent`). A failed send is tried again at the
  next check; one cut off by a restart, at the first check more than 10 minutes later. An email whose outcome is unknown (for example SES accepted it but the
  answer never arrived) may be sent again.
- Whatever is still open is emailed at the first check too, so expect one email for each open item when you switch this
  on. Nothing is sent for what is over: filed, issued, cancelled, or past its deadline.
- Two items that would read exactly the same (two issues to one person on one date) go out as one email.
- "Today" is the date in the server process's time zone (`TZ`). On a UTC server the last day of a deadline ends during
  the US evening before.
- `BACKUP_MARKER_FILE` is a file your backup job touches when it succeeds. Leave it unset to turn that check off. The
  service must be able to see it: under the unit in `deploy/`, not in `/home` or `/tmp`.

## A public portal, with the app kept private

`server/serve.mjs` can serve the holder portal by itself on a second local port, so holders reach it from the internet
while the admin app stays on a private network (or behind a sign-in proxy). Set, then restart:

```
PORTAL_PUBLIC_PORT=8081
PORTAL_URL=https://portal.example.com   # invitation links use this address
```

and point a tunnel for that hostname at `http://127.0.0.1:8081`. `server/public-portal.mjs` is an allowlist: the
holder page (at `/`), its assets and the holder's own calls. Publishing, invitations, exercise decisions, sign-up, the
admin app, MCP and share links answer 404 there, with or without the admin token.

- It is written for a **Cloudflare Tunnel**: the sign-in limit counts `CF-Connecting-IP`, which Cloudflare overwrites.
  Behind another proxy, have it set that header to the visitor's address and drop any value the visitor sent.
- Keep the app's own port (`PORT`) off the public hostname.
- "Sign here" opens SignuDoc in a frame, so holders outside your network can sign only if `SIGNUDOC_URL` is reachable
  for them and SignuDoc allows the portal's address for embedded signing.
- "Forgot password" and emailed codes need email to be set up (below). Without it, send a new invitation, which resets the
  password.

## Endpoints (`/api/portal`)

Admin (header `Authorization: Bearer $PORTAL_ADMIN_TOKEN`):

| Method and path | Body / result |
| --- | --- |
| `POST /publish` | `{snapshots:[{holderId, snapshot}]}`. Each snapshot's `holder.id` must equal its `holderId`; 1 MB limit each. |
| `POST /invites` | `{holderId, email, name}` -> `{token, link, expiresAt}`. Replaces any live invite for that holder. |
| `POST /revoke` | `{holderId}` |
| `GET /admin/status` | Holder overview: invited, accepted, last sign-in, two-step, last published. |
| `GET /requests?status=pending` | Exercise and cash-out requests, brought up to date first. |
| `POST /admin/requests/:id/confirm` | `{receivedOn, reference}` -> the request and the ledger entry to save. Repeatable. |
| `POST /admin/requests/:id/complete` | Completes it once the entry is in the saved records (409 `not_saved` before). |
| `POST /admin/requests/:id/reopen` | `{payBy, note}`. Back to waiting for payment; only while nothing is recorded. |
| `POST /admin/requests/:id/cancel` | `{note}`. Not after a payment was confirmed. |
| `GET /admin/offers` | Offer answers waiting to be written to the ledger. Marks those already saved as completed. |
| `POST /admin/offers/:grantId/reject` | Turns down a waiting answer instead of recording it. |
| `POST /admin/offers/notify` | `{grantIds, reminder}`. Tells holders of open offers. |
| `POST /requests/:id/decide` | `{decision:'approved'|'declined', note, payBy}`. Repeating the same decision is harmless; another one is 409. Without saved records: `ledgerEntryId` instead of `payBy`. |

Owner or admin account session only (not the shared token):

| Method and path | Body / result |
| --- | --- |
| `GET /admin/holder-settings` | `{levels:{holderId: level}, beneficiaries}` |
| `POST /admin/holder-settings` | `{holderId, level}` |
| `GET /admin/holder-beneficiaries` | CSV of every holder's beneficiaries; recorded. |

Holder (cookie `portal_session`):

| Method and path | Meaning |
| --- | --- |
| `POST /invite/inspect`, `POST /invite/accept` | Token in the JSON body. Accept sets the password and signs in. |
| `POST /login` | `{email, password, code?}` -> `{needsCode:true, by:'app' or 'email'}` when two-step is on. With emailed codes, a call without `code` sends one (at most one a minute). |
| `POST /password/forgot`, `POST /password/reset` | `{email}` always answers the same. `{token, password}` sets the password; the second step still applies. |
| `POST /2fa/email/start`, `/2fa/email/enable` | Choose emailed codes as the second step: send a code, then confirm it. |
| `POST /logout`, `GET /me` | `/me` returns `{email, snapshot, publishedAt, requests, offers, twoStep, capTableLevel, capTable?}` for the signed-in holder only. |
| `POST /offers/:grantId` | `{response: 'accept' or 'decline', name, termsHash}`. The holder's own offer only. |
| `GET, POST /beneficiaries` | Own list; `{beneficiaries:[{name, relationship, contact, percent}]}` to save. |
| `POST /2fa/start`, `/2fa/enable`, `/2fa/disable` | Authenticator app setup; 8 backup codes shown once. |
| `POST /requests/quote` | `{grantId, shares, kind, method, early}` -> the terms, their hash and the estimate. |
| `POST /requests` | The quote's choices with `{name, termsHash, note}`. Without saved records: `{grantId, shares, note}`. |
| `POST /requests/:id/cancel`, `/payment` | Withdraw before paying (a cash-out: before it is approved). `{reference, paidOn, uploadId}` reports a payment. |
| `POST /sign/envelopes/:id/embed-link`, `GET /sign/envelopes/:id/files/signed` | Signing, restricted to the holder's own envelopes (see below). |

Requests and offer answers share one store and one state list (`api/_lib/portal/requestStates.js`): pending,
approved, awaiting_payment, payment_reported, completed, declined, cancelled, expired. A row without a `kind` is an
exercise request. Cash exercise: pending, awaiting_payment, payment_reported, completed. Net exercise and cash-out:
pending, approved, completed.

## Security decisions

- **Isolation by construction.** `holderSnapshot` copies none of another person's name, id or email (co-signers on a
  shared envelope appear as "Company" or "Another signer"; a certificate carries the company's signatories). The one
  exception is the cap table a person is given access to, built separately by the server. The server stores one
  snapshot per holder and
  `/me` reads `snapshots[session.holderId]`; no client-supplied id is ever used to find data. Tests cover
  the snapshot content, `/me` per session, requests, signing routes and revocation.
- **Tokens.** Invite tokens and session ids are 256-bit random values; only their SHA-256 is stored. Invites expire
  after 7 days and work once. The invite token travels in the URL fragment (not sent to servers or logs), and
  the page removes it from the address bar at once.
- **Passwords.** scrypt (N=16384, r=8, p=1, 16-byte salt), at least 10 characters. Unknown emails take the same time
  as wrong passwords and give the same message.
- **Lockout.** Five wrong codes lock the account for 15 minutes. Five wrong passwords from one address lock it for that
  address only, so someone who knows a holder's email cannot keep them out; 50 from all addresses together lock it for
  everyone. Guesses are counted before they are checked, and stored in the database, so this works across instances. A per-address limiter (30 attempts per 10 minutes) is in memory only, so treat it as a
  speed bump; the account lockout is the real control.
- **Two-step.** Each person chooses an authenticator app (recommended) or codes by email.
  - App: TOTP (RFC 6238, the same `totp.js` as the admin app), each code usable once, 8 hashed backup codes. The key is
    stored encrypted (ACCOUNTS.md, "Two-step keys").
  - Email: 6 random digits, stored only as a salted hash, usable once for 10 minutes, sent only after the right password.
    It protects as well as the person's mailbox does.
  - App users are never offered an emailed code instead. Someone on emailed codes can move to the app, not back.
- **Forgot password.** A link by email, usable once for 30 minutes, three an hour per address. It changes the password only,
  signs out every device and tells the person. With emailed codes, someone who controls the mailbox can therefore get in.
  A lockout caused by wrong codes is not lifted by a reset.
- **Sessions.** Cookie `portal_session`: `HttpOnly; Secure; SameSite=Lax; Path=/api/portal`, 12 hours, stored server side
  so revoke and logout take effect at once. State-changing calls need a JSON content type and an `Origin` that
  matches the host or `APP_ORIGIN`.
- **Signing.** "Sign here" calls `/api/portal/sign/...`, which checks that the envelope and signer id are in the
  signed-in holder's own snapshot and marked as theirs, then asks SignuDoc for the embed link. The SignuDoc API key
  stays on the server. With the server's signing records in use, the envelope must also belong to the holder's company. The holder bundle sets `EQUITY_SIGN_API` so `openEmbedded` in `src/signing.js` uses that route.
- **Admin token.** One shared secret compared in constant time. It sits in the admin's `sessionStorage` while they
  work. This matches the single-admin model of the app; it is not per-user admin auth.
- **Holder bundle.** `portal.html` loads only `portalMain.js`, `portalView.js` and the small signing client; it contains
  no model, template or PDF code (checked in the build output).

## Limits

- One company per deployment. A holder is identified by the stakeholder id in the admin's data.
- Signature status on the holder page is the last published value. After someone signs, status updates when the admin's
  app refreshes envelopes and publishes again (there is no webhook-to-snapshot path yet).
- Exercise requests cover ISOs, NSOs and warrants. RSU settlement and SAR payouts stay admin-only.
- The exercise agreement is signed by typing a name in the portal. It is not a SignuDoc document.
- Without saved company records (browser-only or token-only) the portal keeps the simple request: no terms to sign, no
  payment steps, no cash-out.
- A new cash-out window or price does not change requests already signed; approve or decline those first.
- The admin must republish for holders to see new records.
- The portal shows the 83(b) status the admin has recorded; it cannot file anything. An owner or admin can fill in the
  election from the ledger (Manage equity > 83(b) elections > Prepare 83(b)) and send it to the holder to sign; the holder
  prints it, adds their taxpayer ID and mails it.

## Tender offers

Under **Equity > Tender offers** an owner or admin records an offer: a share class, a price per share, a first and
last day, the most shares bought in all, an optional limit per holder, the buyer (the company or a named person) and
optionally who may take part.

- Holders who may sell see the terms in the portal after signing in, and say how many shares they would sell. They
  can change or withdraw the answer until the last day. They see only their own answer.
- Only fully vested shares of the class can be offered. Options must be exercised first.
- The server checks every answer against the company's records and its own date, not the browser's.
- After the last day, **Work out settlement** reads the answers, cuts everyone back in the same proportion if too much
  was offered (whole shares; leftovers go to the largest remainders), and on confirmation records ledger entries
  dated that day: a buyback by the company, or a transfer to the buyer. Holdings are read again at that moment.
- The server refuses a new ledger entry that names an offer unless the offer is recorded and not cancelled, its last
  day has passed, and the entry has the offer's class, price and buyer.
- Answers from two records that were merged count as one holder's.
- A stock split dated on or after the opening day stops settlement: cancel the offer and make a new one.
- Elections are stored in `portal_elections` (migration 018).

The app does not move money, work out tax, produce offer documents or send notices about an offer. Tender offers are
regulated; take legal advice.

A Word template marked "Tender offer notice" is shown with the offer ([WORD-TEMPLATES.md](WORD-TEMPLATES.md)).
