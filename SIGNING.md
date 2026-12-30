# Signing documents with SignuDoc

Equity Ledger (`app/`) turns any document it generates (agreement templates, packet documents,
SAFEs) into a real PDF in the browser, with a final "Signatures" page laid out at fixed
coordinates, and sends it for physical signature through your own [SignuDoc](signudoc/) install.

```
browser (app/src/signing.js) --same-origin--> /api/sign/*  (app/api, holds the API key)
                                                   |  Bearer sdk_...
                                                   v
                                            SignuDoc /api/v1  --webhook--> /api/sign/webhook
```

The SignuDoc API key never reaches the browser. There are two modes:

- **Browser-only** (no accounts backend: no `DATABASE_URL` and no `ACCOUNT_DATA_FILE`, or `SIGNING_AUTH=off`):
  as before. The app keeps its data in `localStorage`, the bridge stores nothing, only the `Origin` is checked, the
  browser polls `GET /api/sign/envelopes/:id` and writes the result into `data.signatures`. The webhook only
  verifies, dedupes and logs.
- **Server mode** (`DATABASE_URL` or `ACCOUNT_DATA_FILE` set, or `SIGNING_AUTH=on`; the same switch as accounts,
  see ACCOUNTS.md): every route needs an account session and membership of the company concerned, envelopes are
  tagged with their company and stored (migration `004_signing.sql`), the webhook keeps them current, and the signed
  PDF and certificate are kept as encrypted copies. Details in "Server mode" below.

## Automatic setup on the server (deploy/ibm)

On the IBM server, SignuDoc and the app are installed by `deploy/ibm/setup-signudoc.sh` and `setup-app.sh`, and one
script connects them so nobody has to open SignuDoc's own setup screens. Run it as root:

```sh
cd /opt/equity-ledger/src/app
npm run connect-signudoc -- --admin-email you@example.com
```

Or let the installers do it: `ADMIN_EMAIL=you@example.com SIGNUDOC_REF=<commit> bash setup-signudoc.sh` calls it at the
end, and `setup-app.sh` calls it when SignuDoc is installed and the app env has no `SIGNUDOC_API_KEY` yet.
`--admin-email` is needed on the first run only (it becomes the SignuDoc login; nothing is hard-coded in the repo).

What `server/connect-signudoc.mjs` does, in order (no dependencies; reads `/etc/signudoc.env` and `/etc/equity-ledger.env`):

1. Waits for SignuDoc on `127.0.0.1:3000`.
2. If SignuDoc has no administrator yet, runs its first-run setup with `SETUP_TOKEN`, your email and a generated 32
   character password. The email and password go to `/etc/signudoc-admin.cred` (root only, mode 0600) and are never printed.
3. Signs in as that administrator (the stored login on later runs).
4. Makes the API key "Equity Ledger" with Read and write access, or reuses the working one already in the app env. If a key
   with that name exists but its secret is lost (SignuDoc shows it once), it is revoked and a new one made.
5. Allows `APP_ORIGIN` for embedded signing.
6. Makes the webhook `<APP_ORIGIN>/api/sign/webhook` for all envelope events and keeps its signing secret.
7. Writes `SIGNUDOC_URL` (SignuDoc's tailnet address: `BETTER_AUTH_URL` when set, else `APP_URL`), `SIGNUDOC_PUBLIC_URL`
   (`APP_URL`, only when it differs: see "Signing from outside"), `SIGNUDOC_API_KEY` and
   `SIGNUDOC_WEBHOOK_SECRET` into `/etc/equity-ledger.env`, editing those lines in place and keeping every other line (file stays 0600).
8. Restarts `equity-ledger` when that changed anything.
9. Checks that the app's `/api/sign/config` says configured, and has SignuDoc send a signed `webhook.test` event to the app.

It is safe to run again: every step looks first and changes only what is missing, and a second run on a finished install
reports "Nothing needed changing". Output never contains a secret. Exit codes: 0 done, 1 a step failed (the message says which
and why), 2 bad usage, 3 everything is set up but the final check failed (usually a service that still needs a restart).
Options: `--signudoc-env`, `--app-env`, `--cred-file`, `--signudoc-url` (default `http://127.0.0.1:3000`), `--app-url`,
`--org-name`, `--admin-name`, `--support-email`, `--wait <seconds>`, `--no-restart`.

Things it handles because SignuDoc requires them:

- **Private webhook addresses.** SignuDoc refuses to call a private or tailnet address (a `.ts.net` name resolves into
  `100.64.0.0/10`) unless `WEBHOOK_ALLOW_PRIVATE_URLS=1` is in its env. The script adds that line to `/etc/signudoc.env` when
  needed (new installs from `setup-signudoc.sh` already have it) and restarts `signudoc`. Plain-http origins likewise need
  `EMBED_ALLOW_HTTP_ORIGINS=1`.
- **Origin, Host and client address.** Requests come from 127.0.0.1, so it sends SignuDoc's own `APP_URL` as `Origin` and `Host`
  (better-auth checks `Origin` on sign-in) and puts `127.0.0.1` in the header named by `CLIENT_IP_HEADER`, so
  `TRUSTED_PROXIES` and the rate limits see a normal loopback caller. A 429 is waited out using `Retry-After`. A wrong stored
  password is tried once only, so the account is never locked (SignuDoc locks an address after ten wrong passwords).
- **Two-step sign-in.** A script cannot sign in as an administrator with two-step sign-in turned on, and SignuDoc's admin
  routes refuse accounts that must set it up when "require two-step for everyone" is on. The message says so; use a dedicated
  administrator without it.

The Security page of the app (server mode) has an **E-signature** card: whether SignuDoc is connected, its address, when a
webhook last arrived (kept in memory by the running server, so it resets on restart), and **Send a test envelope to myself**
(a one-page generated PDF through the normal send flow; "Try it on this screen" uses embedded delivery and opens the signing
page in a drawer).

### Connecting by hand

If the script cannot be used (or you prefer to click), do the same by hand, then add three lines to `/etc/equity-ledger.env`
and run `systemctl restart equity-ledger`:

1. Open SignuDoc at its address (`APP_URL` in `/etc/signudoc.env`) and create the administrator. First-run setup asks for the
   `SETUP_TOKEN` from `/etc/signudoc.env`, an organization name, a support address and a password of 15 to 128 characters.
2. Settings, Organization, **API keys**: a key named "Equity Ledger" with **Read and write** (step 2 below). Copy `sdk_...`.
3. Settings, Organization, **Embedded signing**: add the app's origin (step 3 below).
4. Settings, Organization, **Webhooks**: add `<APP_ORIGIN>/api/sign/webhook` for the envelope events and copy `whsec_...`
   (step 5 below). A tailnet address needs `WEBHOOK_ALLOW_PRIVATE_URLS=1` in `/etc/signudoc.env` and `systemctl restart signudoc` first.
5. In `/etc/equity-ledger.env` set `SIGNUDOC_URL=<APP_URL of SignuDoc>`, `SIGNUDOC_API_KEY=sdk_...`, `SIGNUDOC_WEBHOOK_SECRET=whsec_...`.
6. To let the script take over later, save the administrator's login in `/etc/signudoc-admin.cred` (mode 0600):
   `ADMIN_EMAIL=you@example.com` and `ADMIN_PASSWORD=...` on two lines. This is also the way out when SignuDoc was already
   set up by hand and the script says "already has an administrator, but no login is stored here".

The numbered sections below describe the same steps for other hosts (Vercel and local development).

## Signing from outside, and email (deploy/ibm)

By default SignuDoc is on the tailnet only and sends no email. `deploy/ibm/setup-sign-edge.sh` adds one small service,
`signudoc-edge` (`app/server/sign-edge.mjs`, its own unprivileged user, loopback only), with two listeners:

| Listener | What it is |
| --- | --- |
| `127.0.0.1:3010` | the public signing pages: an allowlist proxy to SignuDoc (`public-sign.mjs`), for a Cloudflare Tunnel |
| `127.0.0.1:3011` | a Resend-compatible mail relay that sends through Amazon SES (`mail-relay.mjs`) |

Do these in order:

1. Deploy the current app (it must read `SIGNUDOC_PUBLIC_URL`; the script stops if it does not).
2. In Cloudflare, add a tunnel public hostname for the public address with service `http://127.0.0.1:3010`. Never point
   it at port 3000. It answers with an error until step 3. Doing this first means no emailed link ever leads nowhere;
   the script stops if the host name does not resolve.
3. On the server, as root:

```sh
cd /opt/equity-ledger/src/deploy/ibm
PUBLIC_SIGN_URL=https://sign.example.com bash setup-sign-edge.sh     # EDGE_EMAIL_FROM=... to choose the sender
```

It copies `SES_*` and the sender (`EMAIL_FROM`) from `/etc/equity-ledger.env` without printing them into
`/etc/signudoc-edge.env` (0600), and edits these lines of `/etc/signudoc.env` (still 0600; the original is kept once as
`/etc/signudoc.env.before-sign-edge`):

| Line | Value | Why |
| --- | --- | --- |
| `APP_URL` | the public address | signing, download and logo links in emails, and embedded signing links |
| `BETTER_AUTH_URL` | the old tailnet address | administrators keep signing in there; SignuDoc trusts both origins |
| `RESEND_API_KEY` | a random key for the relay (replaces a real Resend key) | only SignuDoc may send through it |
| `RESEND_BASE_URL` | `http://127.0.0.1:3011` | where SignuDoc's Resend library sends |
| `RESEND_FROM_EMAIL` | the SES sender | so Settings, Email, reports the domain as verified |

(The app also needs the holder portal's address allowed to frame signing pages; `connect-signudoc` adds `PORTAL_URL`.)

Then it restarts SignuDoc and runs `connect-signudoc`. The app keeps calling the API at `SIGNUDOC_URL` (tailnet) and
needs `SIGNUDOC_PUBLIC_URL` for the signing frame and its `frame-src`; an app version that does not read it cannot show
signing on screen once the split is made (`connect-signudoc` warns). If `connect-signudoc` cannot run (no
`/etc/signudoc-admin.cred`, or it fails), the script writes the app's two addresses itself; run it later to allow the
signing frame. Cloudflare is configured by hand (step 2); the script does not touch it.

SES needs the sender (or its domain) verified, production access to reach addresses that are not verified, and an IAM
user allowed to send **raw** messages (`ses:SendEmail` and `ses:SendRawEmail`).

### Operations

- **Address:** `PUBLIC_SIGN_URL` in `/etc/signudoc-edge.env`. Health, on the server only: `curl http://127.0.0.1:3010/healthz`.
- **Public:** signer pages (`/sign/...`, `/embed/sign/...`), download pages and links, the signer's API calls
  (`/api/signing/...`, `/api/download/...`), the logo, page assets, `/signer-privacy`, `/electronic-signatures`,
  `/accessibility`, `/terms` and `/privacy`. **Everything else is 404**, including sign-in, sign-up, setup, the dashboard,
  templates, `/verify`, and the admin, v1 and internal APIs. `/` (where the logo links) is a one-line "use the link in
  your email" page. Request headers are an allowlist, the only cookie is the signer's passed-check cookie, and the
  visitor's address is Cloudflare's `CF-Connecting-IP` (a request without one is refused).
- **Emails to senders** that link to `/envelopes/...` point at the public address, where they get a plain "use the
  internal address" page. Sign-in, verification and password-reset emails to SignuDoc users link to the tailnet address.
- **Email:** always from `EDGE_EMAIL_FROM`; only the display name SignuDoc asks for is kept. The same
  `Idempotency-Key` is sent once for 24 hours, remembered in memory only (a restart forgets it; if SES never answers, a
  retry can send twice). Messages over 2 MB are handled one at a time. Addresses and content are not logged. Open and click tracking and Resend webhooks do not exist
  here, and bounces go to whatever SES is set up to do with them.
- **Checking the seal:** set `EDGE_SEAL_HELP_URL` in `/etc/signudoc-edge.env` to an https page that publishes the seal
  certificate's SHA-256 fingerprint, then restart `signudoc-edge`. The email that brings each signer the finished document then
  ends with the steps for trusting the seal in Adobe Acrobat or Foxit. Unset (the default), or not an https address, adds nothing.
- **A slow last signature:** SignuDoc answers the last signer's Finish only after sending every completion email. The
  service waits 10 minutes for that, but Cloudflare gives up sooner (about 100 seconds by default; not tested here). The
  signer then sees an error although the signature is recorded; reloading the page shows it.
- **Logs:** `journalctl -u signudoc-edge`.
- **After deploying new app code:** run `setup-sign-edge.sh` again (the service runs a copy in `/opt/signudoc-edge`).
- **Turn off:** remove the tunnel's public hostname (outside access only, email keeps working), or
  `systemctl disable --now signudoc-edge` (public pages and email). To go back entirely:
  `cp -p /etc/signudoc.env.before-sign-edge /etc/signudoc.env && systemctl restart signudoc`, then run `connect-signudoc`,
  then disable the service. If `connect-signudoc` cannot run (no `/etc/signudoc-admin.cred`), delete the
  `SIGNUDOC_PUBLIC_URL` line from `/etc/equity-ledger.env` and run `systemctl restart equity-ledger` instead. Links
  already emailed with the public address stop working. The copy is from before the first run, so later edits to the file
  are lost: to keep them, instead set `APP_URL` to the `BETTER_AUTH_URL` value and remove `BETTER_AUTH_URL`,
  `RESEND_BASE_URL`, `RESEND_FROM_EMAIL` and the relay's `RESEND_API_KEY`.

## 0. Get the SignuDoc code

`signudoc/` is a git submodule of https://github.com/NYLLON-SOFTWARE/signudoc and tracks upstream
(do not edit it).

```sh
git submodule update --init
```

## 1. Deploy SignuDoc

Click **Deploy to Vercel** in `signudoc/README.md` (it creates Neon, Blob and Resend for you), then
follow `signudoc/docs/self-hosting.md`: wait for the first deploy (redeploy if Vercel says
"One or more integration resources failed to provision"), claim the install by opening it, set the
"Send email from" address at your own domain and add the DNS records it lists. Set a
`BETTER_AUTH_SECRET` as that guide says.

## 2. Create an API key

In SignuDoc, Settings, Organization, **API keys**: name it "Equity Ledger", choose **Read and
write**, pick an expiry, and copy the key (`sdk_...`, shown once). A key acts as the administrator
who made it, so consider a dedicated administrator account ("Equity Ledger") so envelopes are sent
in its name.

## 3. Allow the app for embedded signing (optional)

Settings, Organization, **Embedded signing**: add the exact origin of the app, for example
`https://equity.example.com` (no path). Until one is listed, `delivery: 'embedded'` sends are
refused. For local dev add `http://localhost:5173` and set `EMBED_ALLOW_HTTP_ORIGINS=1` on the
local SignuDoc (ignored on Vercel).

## 4. Deploy the app with the bridge

`app/` is a Vite project with a serverless function in `app/api/` (Node, no framework). Deploy it as
its own Vercel project with **Root Directory = `app`**; Vercel builds the Vite app and serves
`api/sign/[...path].js` as the bridge. Set these environment variables (Production):

| Variable | Value |
| --- | --- |
| `SIGNUDOC_URL` | Your SignuDoc address, e.g. `https://sign.example.com` |
| `SIGNUDOC_API_KEY` | The `sdk_...` key from step 2 |
| `SIGNUDOC_WEBHOOK_SECRET` | The `whsec_...` secret from step 5 |
| `APP_ORIGIN` | The app's exact origin, e.g. `https://equity.example.com` (comma separated list allowed). Browser calls from any other `Origin` are refused, and embedded signing links are minted for it. |

Routes (all under `/api/sign`): `GET /config`, `GET /status` (connected or not, SignuDoc address, last webhook seen; needs a session in
server mode; used by the Security page card), `POST /uploads`, `POST /envelopes` (multipart
`file` + `data`, `Idempotency-Key` header; JSON with `uploadId` after an upload), `GET /envelopes/:id`,
`POST /envelopes/:id/embed-link` (`{signerId}`), `POST /envelopes/:id/remind`, `POST /envelopes/:id/void`,
`GET /envelopes/:id/files/signed`, `GET /envelopes/:id/files/certificate`, `POST /webhook`.

Large PDFs: Vercel limits a request to about 4.5 MB. Above 4 MB the client asks the bridge for an
upload slot (`POST /uploads` -> SignuDoc `/api/v1/uploads`), PUTs the PDF straight to storage, then
creates the envelope from JSON. (Text PDFs from our templates are tens of KB, so this is a safety net.)

**Protect the bridge.** `Origin` checks stop other websites, not other callers: anyone who can reach the
bridge URL can send documents with your key. Put the app behind your own access control (Vercel
Deployment Protection / password protection, or an auth layer in front of `/api`) before using it for
real documents.

## 5. Add the webhook

SignuDoc, Settings, Organization, **Webhooks**: add `https://<your app>/api/sign/webhook`, select the
envelope events (sent, signed, completed, declined, voided, expired), and copy the `whsec_...` secret into
`SIGNUDOC_WEBHOOK_SECRET`. The bridge verifies the Standard Webhooks signature, rejects timestamps more than 5
minutes off, and ignores a repeated `webhook-id` (in memory, per warm instance). Use "Send test" to check it.
Webhook endpoints belong to the whole SignuDoc install, so the bridge ignores events whose
`metadata.source` is not `equity-ledger` when you extend it.

In browser-only mode status reaches the app by polling `GET /api/sign/envelopes/:id`
(`refreshSignatures(data)` on load, on a timer, or from the Refresh button). In server mode the webhook also
writes the status to the database (see below), and the app can long-poll `GET /api/sign/events`.

## Server mode (accounts, companies, stored envelopes)

Run `node server/migrate.mjs` (applies `server/migrations/004_signing.sql`: tables `sign_envelopes` and `sign_files`).
Needs `DATA_ENCRYPTION_KEY` (the same key as company data) and `DATABASE_URL`. For local development without
Postgres set `SIGNING_AUTH=on` (envelopes go to `server/.signing-data.json`, `SIGNING_DATA_FILE` to move it).
In production without `DATABASE_URL` the bridge stays in browser-only mode, so put your own access control in front.

**Auth.** Calls carry the account session cookie (`account_session`) like `/api/account`. No session: 401
`not_signed_in`. Not a member of the company: 403 `forbidden`. Viewers can read status, lists and files; only
owners and admins can create, remind, void, request embed links or get an upload slot (viewer: 403). Every
non-GET call also needs an `Origin` listed in `APP_ORIGIN` (same CSRF rule as accounts; multipart creates are
checked by Origin alone). `/config` and the webhook need no session (the webhook is checked by its HMAC only).
The old `/envelopes/:id...` routes find the company from the stored envelope; an envelope that was not created
through the bridge, or belongs to a company you are not in, is a 404 there.

**Company tagging.** `POST /envelopes` needs the company: header `X-Company-Id` or `?companyId=`. The server verifies
owner/admin membership and then sets `metadata.companyId` itself (any value the client sent is overwritten), plus
`metadata.docRef` from header `X-Doc-Ref`, `?docRef=` or the client's own `metadata.docRef` (in that order, 200
characters). Other client metadata is kept. A row is written to `sign_envelopes` on create.

**Webhook.** On a verified event the row's status and per-signer states are upserted. This is idempotent and
monotonic: replays and late/older events change nothing (not even `updated_at`), a signer who signed never goes
back, a final status (completed, declined, voided, expired) is never reverted. An envelope with no row is adopted
only when its `metadata.companyId` names an existing company. On `envelope.completed` the signed PDF and the
certificate are fetched from SignuDoc and stored AES-256-GCM encrypted with the company id (plus envelope id and
kind) as AAD, so a copied row will not decrypt for another company. If a file cannot be fetched the webhook
answers 500 and the delivery is not deduped, so SignuDoc retries. A read that finds a completed envelope without
its copies fetches them then.

**Routes** (all under `/api/sign`, session required except `/config` and `/webhook`):

| Route | Role | Answer |
| --- | --- | --- |
| `GET /companies/:cid/envelopes[?docRef=][&limit=]` | any member | `{envelopes: [Envelope]}` newest change first |
| `GET /companies/:cid/envelopes/:id` | any member | `{envelope: Envelope, stale: bool}`; refreshes from SignuDoc unless final (`stale:true` = SignuDoc was unreachable) |
| `GET /companies/:cid/envelopes/:id/files/(signed\|certificate)` | any member | the PDF from encrypted local storage; 404 until stored |
| `POST /envelopes` (multipart or JSON, `X-Company-Id`) | owner, admin | SignuDoc's envelope (status 201), plus the stored row |
| `POST /uploads` (`X-Company-Id`) | owner, admin | SignuDoc upload slot |
| `GET /envelopes/:id`, `.../files/(signed\|certificate)` | any member | SignuDoc's own answer (files: stored copy first) |
| `POST /envelopes/:id/remind`, `/void`, `/embed-link` | owner, admin | SignuDoc's answer |
| `GET /events?companyId=&since=&wait=` | any member | long-poll, below |

`Envelope` = `{id, companyId, docRef, title, status, final, signers: [{id, ref, name, email, role, step, status,
viewedAt, signedAt, declinedAt}], createdBy, createdAt, updatedAt, completedAt, files: {signed, certificate}}`
(times are epoch milliseconds, `status` is `draft|sent|completed|declined|voided|expired`, signer `status` is
`pending|notified|signed|declined`).

**Live status: long-poll.** `GET /api/sign/events?companyId=C` returns `{envelopes: [], cursor}` at once. Then call
`GET /api/sign/events?companyId=C&since=<cursor>&wait=25` in a loop: it answers as soon as an envelope of that company
changes, `{envelopes: [Envelope...], cursor, timedOut: false}`, or after `wait` seconds (max 25) with
`{envelopes: [], cursor, timedOut: true}`; pass the returned `cursor` as the next `since`. Long-poll was chosen over
server-sent events because it is plain request/response: it works unchanged behind `tailscale serve` and any proxy
or serverless host (no buffering, idle-timeout or reconnect semantics to get right), and a missed response only
costs one extra call. A change made in this process wakes waiting calls immediately; changes made by another
instance are found by a 4 second re-check. A fresh page load should also list `GET /companies/:cid/envelopes`.

**Holder portal.** `portalSignedFile` (`app/api/_lib/portal.js` "Sign here" downloads) serves the stored copy when
there is one, and only falls back to SignuDoc when there is not.

## The emailed code

Everyone who is emailed a signing link must also enter a one-time code before the document opens. When they open the link,
SignuDoc offers to email a 6-digit code to the address the request was sent to; it works for 10 minutes. After the right
code, that browser can open the link for 8 hours without another one. The certificate of completion then lists "one-time
code sent by email" next to the signer.

- The bridge sets this (`requireEmailCode`) on every signer of every emailed envelope, whatever the browser sent. There is
  no setting to turn it off.
- Signing on screen (`delivery: 'embedded'`, "Sign here") has no code: SignuDoc refuses it there, because the app decides
  who signs. Envelopes sent before this was added keep working without one.
- It shows that the person signing can read that mailbox at that moment, so a forwarded link alone is not enough. It does
  not prove who the person is, and signers who share a mailbox can each read the other's code.

## 6. Local development

```sh
# terminal 1: SignuDoc (needs Docker for Postgres)
cd signudoc
npm install
npm run db:start
EMBED_ALLOW_HTTP_ORIGINS=1 npm run dev        # http://localhost:3000; create the admin, make an API key

# terminal 2: signing bridge (reads app/.env.local)
cd app
npm install
# app/.env.local:
#   SIGNUDOC_URL=http://localhost:3000
#   SIGNUDOC_API_KEY=sdk_...
#   SIGNUDOC_WEBHOOK_SECRET=whsec_...     (optional locally)
#   APP_ORIGIN=http://localhost:5173
npm run bridge                                # http://127.0.0.1:8787

# terminal 3: the app (Vite proxies /api to the bridge)
cd app
npm run dev                                   # http://localhost:5173
```

For webhooks locally set `WEBHOOK_ALLOW_PRIVATE_URLS=1` on SignuDoc and point the webhook at
`http://127.0.0.1:8787/api/sign/webhook`. Email delivery needs Resend configured on SignuDoc; embedded
delivery sends no invitation emails.

## What was verified

`node src/signEdge.test.js` in `app/` covers the public pages' allowlist (against a stub SignuDoc) and the mail relay
(against a fake SES). `npm test` in `app/` runs `src/signing-server.test.js` (server mode: auth and roles, metadata injection, webhook
idempotency, encrypted files, list filtering, long-poll, with a fake SignuDoc and in-memory stores) and
`src/esign.test.js` (no network): role mapping for every template, PDF
rendering of every template with field placement inside page bounds, webhook signature checks (valid,
tampered, stale, rotation), `applySignuDoc` / `data.signatures`, and the bridge guards. It has not been run
against a live SignuDoc install.

## Sending an uploaded PDF

Any PDF under **Documents > Uploaded documents** has **Send for signature**: add the signers, click the page where each
one signs, dates or initials, then send. The boxes are placed in Equity Ledger and go to SignuDoc with the file (20 MB at
most). **Email each signer a link** (with a one-time code, see "The emailed code") needs an email provider set up in SignuDoc, and signers need to be able to open
SignuDoc's address. Signing on screen needs neither provider nor email.

To save several at once, tick them and choose **Download selected**. The zip holds the signed PDF of each document everyone
has signed and the original of any other; **Include signing certificates** adds the certificates. If any file cannot be
fetched, nothing is saved.
