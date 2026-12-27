# Read API

Other systems can read a company's records, and stage drafts, with an API key. It is available in server mode only
(see [ACCOUNTS.md](ACCOUNTS.md)) under `/api/v1`. Assistants that speak MCP use [MCP.md](MCP.md) instead.

## Keys

An owner or admin makes keys under **Company > API keys**.

- A key is shown once. Only its SHA-256 is stored.
- It belongs to one company and carries its own read permissions, by the same areas as custom roles. It can be
  limited to departments or cost centres.
- It can expire (1 to 365 days) and can be revoked at any time.
- It stops working when the person who made it is no longer an owner or admin of the company.
- Making, revoking, using and refusing a key are written to the company's audit log. The log never holds the key.
- Each key may make 120 calls a minute. Failed sign-ins are limited per address.

Send it in a header: `Authorization: Bearer elak_...`. Cookies are not read and no cross-origin header is sent, so
call the API from a server, not from a web page.

## Endpoints

All answers are JSON. Errors are `{ "error": { "code", "message" } }`.

| Method and path | Needs | Gives |
|---|---|---|
| `GET /api/v1/company` | Settings | Company name and profile |
| `GET /api/v1/people?asOf=` | People | Person records |
| `GET /api/v1/captable?asOf=` | Cap table | Holdings and totals |
| `GET /api/v1/awards?asOf=` | Awards | Awards with vested, exercised and outstanding units |
| `GET /api/v1/transactions?from=&to=&limit=&offset=` | Whole record | Ledger entries as they read today (after corrections) |
| `GET /api/v1/reports` | Reports and whole record | The report library |
| `GET /api/v1/reports/:id?asOf=&from=&to=` | Reports and whole record | One report's columns and rows |
| `POST /api/v1/drafts` | Stages drafts | A pending import |

"Whole record" means Cap table, People, Awards, Exercises and Fundraising together, with no department limit.

Fair market values also need the Valuation permission. Without it the 409A value history report is refused and not
listed, the exercise report comes without its value and spread columns, and net exercise entries in `/transactions`
come without the value they were done at. What a cash-out paid, and its price per unit, are left out too. The number of
shares withheld is still shown.

A key limited to departments gets only its own people, and totals over those people only.

`asOf`, `from` and `to` are dates written `YYYY-MM-DD`. `limit` is 1 to 1,000 (default 200).

## Staging drafts

`POST /api/v1/drafts` takes the same body as the MCP `stage_entries` tool (see [MCP.md](MCP.md)), as
`application/json`, up to 2 MB. Nothing changes until an owner or admin accepts the draft under
**Companies > Pending imports**. A key may stage drafts only with the Cap table permission and no department limit,
because the answer reconciles against the whole cap table.

```bash
curl -H "Authorization: Bearer $KEY" https://<host>/api/v1/captable?asOf=2026-12-31
```

## Not built

There are no connections to HR or payroll systems and no electronic filing with the IRS or any state. Each needs an
account with an outside provider. Another system can use this API to read records and stage drafts.
