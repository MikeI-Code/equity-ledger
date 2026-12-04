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

Routes (all under `/api/sign`): `GET /config`, `POST /uploads`, `POST /envelopes` (multipart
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

`npm test` in `app/` runs `src/signing-server.test.js` (server mode: auth and roles, metadata injection, webhook
idempotency, encrypted files, list filtering, long-poll, with a fake SignuDoc and in-memory stores) and
`src/esign.test.js` (no network): role mapping for every template, PDF
rendering of every template with field placement inside page bounds, webhook signature checks (valid,
tampered, stale, rotation), `applySignuDoc` / `data.signatures`, and the bridge guards. It has not been run
against a live SignuDoc install.
