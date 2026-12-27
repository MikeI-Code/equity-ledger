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
| `app/api/_lib/accounts/access*.js`, `app/src/accessModel.js` | Custom roles: what may be granted, the filtered view, the narrow saves and their routes. |
| `app/src/accessPages.js`, `app/src/accessViewHtml.js` | Client: role editor, preview and assignment; the page a custom role member gets. |
| `app/server/migrations/017_custom_roles.sql` | Postgres: `company_roles`, `memberships.role_id`, `custom` in the role checks. |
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

No session: `GET /config`, `POST /signup` (-> `{needsCode, ticket}` on a server that sends email; send the same body again
with `code` and `codeTicket`), `POST /login` (-> `{needsCode, ticket}` when two-step is on),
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

Custom roles (`/companies/:id` +): `GET /roles` (owner, admin); `POST /roles`, `PUT|DELETE /roles/:roleId`,
`POST /roles/preview`, `POST /access-invites {email, roleId}`, `PUT /members/:userId/access {roleId}` (owner);
`GET /access`, `GET /access/export.csv`, `POST /access/changes {op, args}` with `If-Match` (custom role members).

API keys (owner, admin): `GET|POST /companies/:id/api-keys`, `DELETE /companies/:id/api-keys/:keyId`; the API they
open is under `/api/v1` ([API.md](API.md)). Single sign-on: `GET /sso/start`, `GET /sso/callback` (below).

Holder portal admin routes (`/api/portal/publish`, `/invites`, `/revoke`, `/admin/status`, `/requests`) also accept
the account session plus header `X-Company-Id`, when the user is owner/admin of that company; they then see and change
only that company's portal rows. `Authorization: Bearer PORTAL_ADMIN_TOKEN` still works and acts on the default company.

## Security decisions

- **Isolation.** Every company route looks up the membership server-side; non-members get 404 (same as a missing id),
  so ids cannot be probed. Roles: viewer = read only; admin = edit data, rename, invite/manage admins and viewers;
  owner = all, including restore, clear, delete and owner changes. The last owner cannot leave or be demoted.
- **Custom roles** are a fourth membership role, `custom`, with a definition per company (stored encrypted). It is
  not one of the built-in roles, so every route, signing, the assistant connection and the holder portal admin refuse
  it unless that route was written to admit it. See [Custom roles](#custom-roles).
- **Passwords** scrypt (shared with the portal), 10+ characters. Unknown emails take the same time and answer.
  5 wrong passwords or codes lock the account for 15 minutes (stored, so it holds across processes); a per-IP limiter
  sits in front. Guesses are counted before they are checked. Passwords asked for inside a session (changing the
  password, turning two-step off) are counted apart, 5 in 15 minutes, so someone guessing at the sign-in page cannot
  stop the signed-in owner from changing the password.
- **Two-step**: TOTP, each code once; 8 hashed backup codes. After the password the server issues a 5-minute single-use
  ticket instead of keeping the password around. Changing the password ends the ticket. The authenticator key is stored
  encrypted with `DATA_ENCRYPTION_KEY`; see [Two-step keys](#two-step-keys).
- **Sign-up** on a server that sends email asks for a 6-digit code sent to the address, typed into the same page within
  15 minutes: 5 tries for each code, 5 emails an hour to one address. The first account needs none, and a server
  without email asks for none.
- **API keys and assistant tokens** belong to the membership they were made in. They end when the person leaves or gets a
  role that could not make them, and stay ended if the person comes back.
- **Invitations** are worth what their sender may still give: when a member leaves or gets a smaller role, the unused
  invitations they could no longer send are withdrawn.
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
- **History and audit**: the last 20 versions are kept for restore. `audit_log` records who did what and when (sign-ins,
  data version numbers, member changes, and refused saves as rule codes only) and never contains company data.

## Two-step keys

Since 1.0.1 the authenticator keys of company accounts and holders are stored encrypted. One stored before that keeps
working and is encrypted at the person's next sign-in. To encrypt all of them at once, after the upgrade has been
checked, run in `app/` with the server's settings (`DATABASE_URL`, `DATA_ENCRYPTION_KEY`):

```
npm run two-step-secrets
```

Run it again after `DATA_ENCRYPTION_KEY` was changed: the older key can be dropped from `DATA_ENCRYPTION_KEYS_OLD` only
once nothing is encrypted with it any more.

**Going back to a version before 1.0.1**: it cannot read encrypted keys, so people with an authenticator app could not
sign in. Stop the server, run `npm run two-step-secrets -- --plain` with 1.0.1, then start the older version.

## Custom roles

An owner names a role, ticks what it may do and, if wanted, limits it to departments or cost centres (the fields on a
person's record). Only an owner makes, changes or gives out roles; an admin can only remove a custom role member.

| Area | View | Change | Approve |
| --- | --- | --- | --- |
| Cap table | holdings and totals | | |
| People | person records | add and edit | |
| Awards | awards | draft option grants | approve draft option grants |
| Exercises | exercises | record a cash exercise | |
| Documents (whole company only) | every uploaded document | | |
| Reports | download the view as CSV | | |
| Fundraising (whole company only) | SAFEs and notes | | |
| Valuation | fair market values | | |
| Settings | company profile | address and phone (whole company only) | |
| Team (whole company only) | who has access | | |

Anything not in the table cannot be granted. A role definition naming something else is refused.

**What the member receives.** `GET /access` builds a new object field by field from the replayed company
(`accessView.js`). The company record, ledger, notes, who recorded what, consents, envelopes, corrected-away values,
versions and audit log are never sent. The member's app does not ask for `/data`, and the server refuses it.

**Limited roles.** A role reaches a person who is in any of its departments or cost centres (case and outer spaces are
ignored). A person with neither recorded is outside every limited role. A limited role gets totals over its own
people only, no percentages or plan balance, and no certificate or award numbers, because those count other people.
A draft set containing anyone else is not shown. A person or award out of reach is answered exactly like one that
does not exist. Such a role cannot change a person's department or cost centre, or anyone's email after adding them.

**Saving.** A whole-company save from a custom role is always refused. The six operations in `accessModel.js`
(`OPERATIONS`) apply one change to the full record, run the same ledger check and compare-and-set as any save, and
write `data.role_change` to the audit log with the operation, role id and record ids. A change the check refuses is
answered with a general message, so that it cannot be used to learn about other records.

**Limits of this.** A limit hides records, not every inference: a role that may see totals can compare them over time,
and a role limited to one person's department sees that person's numbers as its totals. Approval by a limited role
does not say whether the plan has enough left; issuing the grant still checks that. A save refused as stale tells the
member that the company changed, not what changed. The member list and names are not encrypted, as for other roles.

**Deploying.** Run `017_custom_roles.sql` before starting a server with this code: it reads `memberships.role_id`.

## Single sign-on

People can sign in through an OpenID Connect provider (Google Workspace, Microsoft Entra, Okta and the like). It is
off unless these are set:

| Variable | Meaning |
|---|---|
| `OIDC_ISSUER` | The provider's issuer URL, exactly as its discovery document names it |
| `OIDC_CLIENT_ID` | The application's id at the provider |
| `OIDC_CLIENT_SECRET` | Its secret; leave empty for a public client |
| `OIDC_LABEL` | Optional text for the button |
| `APP_ORIGIN` | Required. The first entry gives the redirect address |

Register `<first APP_ORIGIN>/api/account/sso/callback` as the redirect address at the provider.

- The flow is the authorization code flow with PKCE, state and nonce. The ID token's signature (RS256 or ES256),
  issuer, audience and expiry are checked. The provider must use https (plain http is allowed only to this machine
  outside production).
- Single sign-on never creates an account or gives access. The person must already have accepted an invitation and
  belong to a company.
- The first sign-in does not sign anyone in. It finds the account by an email address the provider marks as verified,
  then asks for that account's password (and two-step code) in the same browser, within 10 minutes; that sign-in makes
  the link. An address alone is not enough: nothing here shows that whoever made an account can read its address, so
  someone could have made it with another person's. After the link the provider's issuer and subject are what count.
  There is no screen to undo a link: remove the member instead.
- Links made before this rule stay. If an account may have been made by the wrong person, remove that member.
- Lockout applies, and someone with two-step sign-in is still asked for their code.
- Password sign-in stays available. Removing someone at the provider does not remove them here.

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

### Rolling back to an earlier release

**Restore the database backup taken before the upgrade.** Take one before every upgrade, and keep
`DATA_ENCRYPTION_KEY` with it. Do not run an earlier release against data the newer one has saved: a release that does
not know an entry type ignores it, so it shows wrong holdings (a voided grant comes back, a split is not applied) and
saves over them. Restoring the backup loses what was entered after it; note those entries first and re-enter them.
Restoring an earlier company version inside the app is not a substitute.

Company data with entry types added after the first release is stored with `dataFormat`. A server refuses to read or save a format newer than it knows, which protects
a rollback from a later release to this one. Releases from before the mark ignore it, so for them the backup is the
only protection.

## Moving from the browser-only version

Signed in on the server, open **Companies > Import from this browser** (or the button on the welcome screen). It
uploads the localStorage data saved for the same email into a new company, then offers to delete the local copy.

## Limits

- One holder-portal account per email across the server; a holder id used by one company cannot be published by another.
- "Trust this device" is not offered in server mode (every sign-in with two-step asks for a code).
- No email sending: invitation links are shown to the inviter to send themselves.
