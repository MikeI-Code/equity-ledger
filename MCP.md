# AI assistant access (MCP)

Equity Ledger's server speaks the [Model Context Protocol](https://modelcontextprotocol.io) (MCP). An AI assistant
you run on your own computer can read a company's cap table and **stage imports as drafts**. A person then reviews and
accepts each draft in the app. The assistant can never change the cap table by itself.

It is available in server mode only (`app/server/serve.mjs`, see [ACCOUNTS.md](ACCOUNTS.md)) at `POST /api/mcp`.

Keys for the read API ([API.md](API.md)) are a different thing: an MCP token does not open `/api/v1`, and an API key
does not open `/api/mcp`.

## Why access tokens and not sign-in

The server is normally reachable only over a private network (for example a Tailscale tailnet). A cloud-hosted
assistant cannot reach it. A local client on a machine inside that network can, so access uses **personal access
tokens** that you create in the app and paste into the client. There is no OAuth flow and nothing to register.

## Create a token

1. Sign in, pick the company, open **Security** and find **AI assistant access**.
2. Enter a name (the computer or assistant it is for), choose the access and an expiry, and press **Create token**.
   - **Read only**: the read tools.
   - **Read and stage drafts**: the read tools plus the draft tools. Only owners and admins can create this kind.
3. Copy the token (`elmcp_...`). **It is shown once** and cannot be recovered. Lose it and you create a new one.

The same section lists your tokens with their last-used time, and lets you revoke any of them. Owners and admins see
every member's tokens for the company and can revoke them.

## Connect Claude Code

```bash
claude mcp add --transport http equity-ledger https://<host>/api/mcp --header "Authorization: Bearer elmcp_..."
```

Then `claude mcp list` should show `equity-ledger` as connected, and the tools appear in a session. Add
`--scope user` to make it available in every project.

## Connect Claude Desktop

Claude Desktop starts local servers from its config file (`claude_desktop_config.json`). To reach an HTTP server with
a header, use the small `mcp-remote` bridge, which runs on your computer:

```json
{
  "mcpServers": {
    "equity-ledger": {
      "command": "npx",
      "args": ["-y", "mcp-remote", "https://<host>/api/mcp", "--header", "Authorization:${EQUITY_LEDGER_TOKEN}"],
      "env": { "EQUITY_LEDGER_TOKEN": "Bearer elmcp_..." }
    }
  }
}
```

Restart the app after editing the file. The machine must be able to reach `<host>` (for example be on the tailnet).
Any other MCP client that supports Streamable HTTP and a custom `Authorization` header works the same way.

## Tools

Every tool takes a JSON object. Results carry `structuredContent` (the data) and text content (a one-line summary,
then the same data as JSON). Mistakes in the arguments come back as a tool result with `isError: true` and a message the
assistant can act on.

| Tool | Needs | What it does |
|---|---|---|
| `get_company` | read | Name, state, counts, data version, and what this token may do. |
| `get_cap_table` `{asOf?, by?: holder\|class}` | read | Ownership as of a date, by holder or by class. Same calculation as the app. |
| `list_stakeholders` | read | Stakeholder records. |
| `list_securities` `{type?: shares\|options\|rsu\|safe\|warrant\|all, holderId?}` | read | Certificates (restricted stock shows its schedule and acceleration terms), grants (with vesting and exercise state), SAFEs and notes. |
| `get_ledger` `{from?, to?, limit?}` | read | Ledger entries in date order (default 100, at most 500). |
| `list_documents` | read | Metadata of saved documents. No contents. |
| `export_ocf` `{asOf?}` | read | The company as Open Cap Table Format files, `{files: [{name, json}]}`. |
| `preview_import_ocf` `{files \| ocf, target?}` | read | Parses OCF and shows counts, the reconciliation, skipped items and warnings. Changes nothing, saves nothing. |
| `stage_import_ocf` `{files \| ocf, target}` | draft | Saves an OCF import as a **pending import**. `target` is `new_company` or `this_company`. |
| `stage_entries` `{target?, company?, stakeholders?, classes?, plans?, entries, expected?}` | draft | Saves structured records as a **pending import**, for data held in some other shape. |
| `preview_formation_record` `{record}` | read | Parses a company formation service export (JSON) and shows what it would propose: company profile, officers and directors, founder issuances with vesting, the option pool, and a comparison with this company's ledger (for example `ledger: no vesting / record: 48 months, 12-month cliff`). Changes nothing, saves nothing. |
| `stage_formation_record` `{record}` | draft | Saves the record as a **pending import** (kind `formation`). The record's date of birth, phone numbers, founder addresses and download links are dropped before anything is stored or returned. The cap table is never changed; the documents are added in the app. See [FORMATION-IMPORT.md](FORMATION-IMPORT.md). |

`stage_entries` is validated strictly. Unknown fields, wrong types, impossible dates, duplicate ids and references to
things that do not exist are all rejected with a list of problems, and nothing is saved. The accepted shapes are in the
tool's input schema (`tools/list`); in short:

- `stakeholders`: `{id, name, type?: individual|entity, relationship?, email?, title?}`
- `classes`: `{id, name, kind: common|preferred, authorized, issuePrice?, liqPref?, participating?, participationCap?, seniority?, conversionRatio?, voting?, prefix?}` (at least one common class must exist)
- `plans`: `{id, name, classId}`
- `entries`: each has `id`, `type`, `date` (YYYY-MM-DD) and the fields of its type: `issue`, `grant`, `exercise`, `settle`, `forfeit`, `terminate`, `transfer`, `cancel_cert`, `repurchase`, `pool`, `safe`, `safe_convert`, `change_of_control`, `vesting_amend`. Entries refer to each other by id (a `transfer` names the `certId` of an earlier `issue`, an `exercise` the `grantId` of an earlier `grant`).
- Restricted stock and acceleration. `issue.vesting` is `{months, cliff?}` and makes the shares restricted stock (the company can buy back what has not vested). It may also carry acceleration terms, with the same field names and meaning as an award grant: `acceleration` (`none`, `single` or `double`), `accelPct` (whole percent of the unvested shares, 1 to 100, default 100), `doubleTriggerWindowMonths` (months after a sale, default 12), `preWindowMonths` (months before a sale, default 3) and `accelIfNotAssumed`. Single trigger vests `accelPct` of the unvested shares when the company is sold while the holder is still in service. Double trigger needs a `change_of_control` entry and a `terminate` entry (`certId`, `reason` `without_cause` or `good_reason`) between `preWindowMonths` before and `doubleTriggerWindowMonths` after the sale; `for_cause`, `resignation` and `other` never qualify. A repurchase only takes what is still unvested after acceleration. A percent or window without `acceleration`, or a window on a single trigger, is rejected. Example for "if within one month before or 12 months after a change in control the purchaser is terminated without Cause or resigns for Good Reason, the Repurchase Option lapses as to 100%": `vesting: {months: 48, cliff: 12, acceleration: "double", accelPct: 100, preWindowMonths: 1, doubleTriggerWindowMonths: 12}`.
- `vesting_amend`: `{certId, vesting?: {months, cliff?}, acceleration?, accelPct?, doubleTriggerWindowMonths?, preWindowMonths?, accelIfNotAssumed?}` with at least one of `vesting` and `acceleration`. `certId` must be an `issue` entry (in the company or earlier in the payload). It records or corrects the vesting terms of those shares without rewriting the issue: `vesting` replaces the monthly schedule (from the issue date), the acceleration fields replace the acceleration terms (`acceleration: "none"` removes them), and a part the amendment leaves out keeps its earlier value. The latest amendment that carries a part wins. If the shares have no vesting schedule at all, the entry has no effect and shows as a mismatch for the reviewer.
- `expected`: optional `{outstandingShares?, fullyDiluted?, byHolder?: [{holderId, shares}]}`, the figures the source system reports, compared with the cap table derived from the records.

Staged records are reconciled before they are saved: every entry must take effect on the date given (an exercise of more
than has vested does not), no class may exceed its authorized shares, no plan reserve may go negative, and `expected`
must match. Problems do not block staging; they show up as mismatches for the reviewer.

### Pending imports

Draft tools never change the cap table until a person approves in the app. A staged import is stored encrypted on the
server and shows up under **Companies, Pending imports** for owners and admins. **Review** opens the same drawer as
**Import Open Cap Table (OCF)**, with the preview, the reconciliation and everything skipped. **Import** applies it exactly
as a file import does (a new company, or added to this company); **Discard** deletes it. Until then the ledger is
untouched. Up to 20 can wait per company.

## Moving from another provider

You can move your data without exporting and re-uploading files by hand:

1. Connect the assistant to your **current provider's** connector (if it offers one) **and** to Equity Ledger, with a
   read and draft token for the company you want to fill.
2. Ask it, for example: *"Read my cap table from my current provider, then preview it as an Open Cap Table Format
   import into Equity Ledger and tell me what does not map or reconcile. If it looks right, stage it."*
3. The assistant reads the source, builds either OCF files or `stage_entries` records, runs `preview_import_ocf`, and
   stages the result. It should report anything skipped.
4. Open **Companies, Pending imports** in Equity Ledger, review the reconciliation and the skipped list, and accept or
   discard.

Treat the result as you would any import: compare it with your signed documents before relying on it. A new company is
the safest target, because you can review it and delete it. Equity Ledger is a tool, not a lawyer (see the README).

## Security model

- **Tokens.** `elmcp_` plus 256 random bits, shown once, stored only as a SHA-256 hash (like sessions). Each token is for
  one company and one member. It is sent as `Authorization: Bearer ...`; without a valid one the server answers 401.
- **Role cap.** A token's scope is `read` or `draft`. It can never exceed the member's role: viewers can only create read
  tokens, and drafting needs an owner or admin. The role is checked **on every call**, so demoting or removing the member
  takes effect immediately, and a token whose member left the company stops working.
- **Custom roles** (see [ACCOUNTS.md](ACCOUNTS.md#custom-roles)) have no assistant access: they cannot create tokens,
  and a token made before the member was moved to one stops working.
- **Expiry and revocation.** Optional expiry (1 to 365 days). Revoke at any time; it takes effect on the next call.
- **Company isolation.** Tools have no company argument. A token only ever reads the company it was made for.
- **Drafts only.** The draft tools write a pending import, never ledger entries. Applying one needs a signed-in owner or
  admin in the app, and goes through the normal versioned save, so version history and "changed elsewhere" protection
  apply.
- **Encryption.** Pending imports are AES-256-GCM encrypted with the data key; the associated data is the company id and
  import id, so a row copied to another company or import does not decrypt.
- **Audit.** Every authenticated call (`initialize`, `tools/list`, `tools/call`, `server/discover`) and every token
  and import action is written to the company audit log: who, which token, which tool, which argument names, success or
  failure. Company data and token values are never logged. `ping` and notifications are not logged. Failed
  authentication with a known token (revoked, expired, member gone) is logged with the reason.
- **Origin.** A request that carries an `Origin` header must match `APP_ORIGIN` (DNS rebinding protection); clients that
  are not browsers send none. Bind the server to localhost or a private network, as the deployment notes describe.
- **Limits.** 300 calls a minute per token, 6 MB per request, 5 MB per pending import.
- **What the assistant sees.** Whatever an assistant reads is sent to the model provider behind it. Create read tokens
  where that is acceptable, give them an expiry, and revoke them when you are done.

## Protocol notes

- Endpoint: `POST /api/mcp`, JSON-RPC 2.0. One JSON response per request; a notification gets `202`. `GET` and
  `DELETE` get `405`. No sessions, no server-sent events.
- Supported revisions: `2026-07-28` (stateless: each request carries `_meta` with the protocol version, plus the
  `MCP-Protocol-Version` and `Mcp-Method` headers, `Mcp-Name` for `tools/call`; `server/discover`), and `2025-11-25`,
  `2025-06-18` and `2025-03-26` (the `initialize` handshake; the server answers with the requested version when it
  supports it, otherwise the newest of those). Capabilities are `{tools: {}}`.
- JSON-RPC batches are accepted only for `2025-03-26` (what a request with no version header is assumed to be), because
  later revisions removed them. One holds at most 20 messages, and each message counts towards the limit of 300 calls
  a minute.
- Errors: `-32700` parse error, `-32600` invalid request, `-32601` method not found, `-32602` invalid params (unknown
  tool, missing tool name), `-32603` internal error, `-32020` header mismatch and `-32022` unsupported version (stateless
  revision). Problems with a tool's arguments or its work are tool results with `isError: true`.
- Code: [`app/api/_lib/mcp.js`](app/api/_lib/mcp.js) (protocol), [`mcp/tools.js`](app/api/_lib/mcp/tools.js) (tools),
  [`accounts/mcp.js`](app/api/_lib/accounts/mcp.js) (tokens and pending imports),
  [`app/src/pendingImport.js`](app/src/pendingImport.js) (validation shared with the app),
  [`app/server/migrations/005_mcp_tokens.sql`](app/server/migrations/005_mcp_tokens.sql) (schema; run
  `npm run migrate`), tests in [`app/src/mcp.test.js`](app/src/mcp.test.js).

## HTTP routes for the app (`/api/account`)

Signed in: `GET|POST /companies/:id/mcp-tokens`, `DELETE /companies/:id/mcp-tokens/:tokenId`,
`GET /companies/:id/imports`, `GET /companies/:id/imports/:importId`, `POST /companies/:id/imports/:importId/accept`
(called by the app after it has applied the import), `DELETE /companies/:id/imports/:importId` (discard). Imports are
owner/admin only.
