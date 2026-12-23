# Server-side accounts and companies

When the app is served by `app/server/serve.mjs` (or `npm run bridge` + `npm run dev`), it detects the account
API (`GET /api/account/config`) and switches to **server mode**: accounts, sessions and company data live on
the server, each login can hold several companies, and data follows the user to any device. Served as plain
static files (no API), it falls back to the old browser-only mode (localStorage).

## Files

| File | Role |
| --- | --- |
| `app/api/_lib/accounts.js` | HTTP routes `handleAccount(Request, env)`, cookie, CSRF check. |
| `app/api/_lib/accounts/service.js` | Sign-up/in, lockout, TOTP, sessions, companies, roles, invites, versions, audit. |
| `app/api/_lib/accounts/ledgerWrites.js` | The only code that overwrites company data: checked save, restore, clear. |
| `app/src/ledgerCheck.js`, `app/src/ledgerRules.js` | What a save may add to the ledger; shared by browser and server. |
| `app/src/corrections.js`, `app/src/correctionsUi.js` | Correction and stakeholder merge entries: replay and screens. |
| `app/src/rebase.js` | "Keep my version" after a conflict: my new entries on top of theirs. |
| `app/api/_lib/accounts/store.js` | `MemoryAccountStore`, `JsonFileAccountStore` (dev), `PgAccountStore`. |
| `app/api/_lib/accounts/mcp.js`, `app/api/_lib/mcp.js` | AI assistant access: tokens, pending imports, `POST /api/mcp`. See [MCP.md](MCP.md). |
| `app/api/_lib/accounts/datakey.js` | AES-256-GCM encryption of company data, key loading and rotation. |
| `app/api/account/[...path].js` | Vercel function. |
| `app/server/migrations/002_accounts.sql`, `003_portal_company.sql` | Postgres schema. |
| `app/src/store.js`, `app/src/companiesUi.js` | Client: server mode, company switcher, Companies page, save status bar. |
| `app/src/accounts.test.js`, `app/src/ledger*.test.js`, `app/src/corrections.test.js` | Tests (part of `npm test`). |

## Environment variables

| Variable | Needed | Meaning |
| --- | --- | --- |
| `DATA_ENCRYPTION_KEY` | production | 32 bytes, 64 hex chars or base64 (`openssl rand -hex 32`). The server refuses to start with `NODE_ENV=production` without it. In dev a random key is created in `app/server/.account-dev-key`. |
| `DATA_ENCRYPTION_KEYS_OLD` | no | Comma-separated older keys, used for decryption only (rotation). |
| `SIGNUP` | no | `off` closes sign-up. The first user can still sign up, and so can anyone holding a live company invitation for their email. |
| `SETUP_TOKEN` | no | If set, the first account must supply it. Recommended when the server is reachable before you sign up. |
| `DATABASE_URL` | production | Postgres. Without it a JSON file is used (`ACCOUNT_DATA_FILE`, dev only; refused in production unless `PORTAL_ALLOW_FILE_STORE=1`). |
| `APP_ORIGIN` | production | Comma-separated allowed origins. State-changing calls must carry one of them in `Origin`. Invite links use the first. |
| `PORTAL_DEFAULT_COMPANY_ID` | no | Company used by the legacy `PORTAL_ADMIN_TOKEN` path and for holder-portal rows from before accounts. Default: the oldest company. |
| `ACCOUNT_DEV_COOKIES` | no | `1` drops `Secure` from the cookie (plain-http dev off localhost). |

## Endpoints (`/api/account`)

No session: `GET /config`, `POST /signup`, `POST /login` (-> `{needsCode, ticket}` when two-step is on),
`POST /login/verify {ticket, code}` (TOTP or backup code), `POST /invites/inspect {token}`, `POST /logout`.

Signed in: `GET /me`, `POST /password {current, password}`, `POST /2fa/start|enable|disable`,
`GET /sessions`, `POST /sessions/:id/revoke`, `POST /invites/accept {token}`,
`GET|POST /companies`, `PATCH|DELETE /companies/:id`, `GET /companies/:id/data`,
`PUT /companies/:id/data` (header `If-Match: "<version>"`; 409 `version_conflict` with the server's `version`;
422 `ledger_rejected` with `problems: [{code, message, entryId}]`),
`GET /companies/:id/versions`, `POST /companies/:id/versions/:v/restore` (owner),
`POST /companies/:id/clear {ifMatch}` (owner), `GET /companies/:id/audit`,
`GET /companies/:id/members`, `POST /companies/:id/invites {email, role}`, `DELETE /companies/:id/invites/:inviteId`,
`PATCH|DELETE /companies/:id/members/:userId`.

Holder portal admin routes (`/api/portal/publish`, `/invites`, `/revoke`, `/admin/status`, `/requests`) also accept
the account session plus header `X-Company-Id`, when the user is owner/admin of that company; they then see and change
only that company's portal rows. `Authorization: Bearer PORTAL_ADMIN_TOKEN` still works and acts on the default company.

## Security decisions

- **Isolation.** Every company route looks up the membership server-side; non-members get 404 (same as a missing id),
  so ids cannot be probed. Roles: viewer = read only; admin = edit data, rename, invite/manage admins and viewers;
  owner = all, including restore, clear, delete and owner changes. The last owner cannot leave or be demoted.
- **Passwords** scrypt (shared with the portal), 10+ characters. Unknown emails take the same time and answer.
  5 wrong passwords or codes lock the account for 15 minutes (stored, so it holds across processes); a per-IP limiter
  sits in front.
- **Two-step**: TOTP, each code once; 8 hashed backup codes. After the password the server issues a 5-minute single-use
  ticket instead of keeping the password around.
- **Sessions**: cookie `account_session`, `HttpOnly; Secure; SameSite=Lax; Path=/api`; only SHA-256 of the id is stored;
  12 h idle, 7 days absolute. Users can list and revoke their sessions; a password change signs out other sessions.
- **CSRF**: non-GET calls need `Content-Type: application/json` and an `Origin` in `APP_ORIGIN`.
- **Encryption at rest**: company data is AES-256-GCM with a random 12-byte IV per write and the company id as AAD
  (a row copied to another company will not decrypt; tampering fails the tag). Names, emails and roles are not encrypted.
- **Concurrency**: writes are compare-and-set on `version`; the client shows "changed elsewhere" with Reload / Keep mine.
- **The ledger is enforced by the server.** A save may only append entries: a saved entry that is missing, changed
  or moved refuses the whole save. New entries must be of a known type with real dates, whole share counts and
  references that exist, and the save must not introduce an over-issue, over-grant, over-exercise or over-transfer.
  The check compares before and after, so faults already in stored data do not lock anyone out. It runs on the version
  that the compare-and-set then writes. Mistakes are fixed with a `correction` entry (replace or void, with a reason);
  merging stakeholders adds a `holder_merge` entry. To add an entry type, add it to `ledgerRules.js` and teach
  `deriveState` about it: a server that does not know a type refuses it, so deploy server and app together.
- **Creating a company** from imported data checks only that entries are readable (known type, real date). Old files
  with broken rules still import and show in the health checks.
- **Restore and clear** are the only ways entries leave the current version. Both are owner-only, audited
  (`data.restored` with the restored version, `data.cleared`), and cannot be requested through a normal save.
- New entries must carry the name of the person saving and a time close to the server's clock, also while the ledger is
  still empty. A company file loaded over an empty ledger keeps its own names and times: the app asks for this with
  `importHistory: true` on the save, the server allows it only when no entry is stored, and audits it as
  `data.history_imported` with the number of entries.
- Certificate numbers already issued do not change. `numberedFrom` in the company data says how many entries are
  numbered in date order (everything an older version saved); later entries are numbered in the order recorded. The
  server refuses a save that moves it.
- **Not verified by the server**: the `by` and `recorded` fields inside an entry come from the client. The audit log
  records the signed-in user for each version.
- **History and audit**: the last 20 versions are kept for restore. `audit_log` records who did what and when (sign-ins,
  data version numbers, member changes, and refused saves as rule codes only) and never contains company data.

## Key rotation

1. Generate a new key; set it as `DATA_ENCRYPTION_KEY` and move the old one to `DATA_ENCRYPTION_KEYS_OLD`. Restart.
2. Each record notes which key encrypted it; new writes use the new key, old records still decrypt.
3. Keep the old key until every company has been saved since (or restore/re-save each), and until older versions
   you might restore have aged out (20 writes). Then remove it from `DATA_ENCRYPTION_KEYS_OLD`.
There is no bulk re-encrypt command yet.

## Backups

- Back up the database (`pg_dump`) **and** the key separately. A dump without the key is unreadable; the key
  without the dump is useless to an attacker who only steals one of them. Never put the key in the same backup set.
- `/etc/equity-ledger.env` holds the key on the IBM host (root only, mode 0600); `deploy/ibm/setup-app.sh`
  generates it on first install and never prints it.
- Losing the key loses all company data. Users can also export the company as JSON from the app.

## Moving from the browser-only version

Signed in on the server, open **Companies > Import from this browser** (or the button on the welcome screen). It
uploads the localStorage data saved for the same email into a new company, then offers to delete the local copy.

## Limits

- One holder-portal account per email across the server; a holder id used by one company cannot be published by another.
- "Trust this device" is not offered in server mode (every sign-in with two-step asks for a code).
- No email sending: invitation links are shown to the inviter to send themselves.
