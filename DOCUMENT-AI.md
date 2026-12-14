# Reading documents with AI

Equity Ledger reads uploaded documents with fixed text patterns first. Those patterns know the documents in
[README.md](README.md#what-it-does) and run entirely in your browser. AI reading is an optional second pass for the
fields the patterns miss: a document with an unusual layout, a state form they have not seen, or wording they do not
know. It is off until the server operator sets a key.

## Where it appears

- **Import a document** (Documents page, command palette): when the patterns leave fields empty, or do not recognise the
  document, the review shows **Fill N missing fields with AI** (or **Read it with AI**).
- **Fill from a document** (Company profile > Details and Registered agent, Settings > Company): after the patterns
  run, **Look for N more with AI** fills the form fields still empty.

Nothing is sent until someone presses one of those buttons. Only owners and admins of the company see them, and only
in server mode (see [ACCOUNTS.md](ACCOUNTS.md)).

## What is sent, and to whom

- **Sent:** the document's text, as already read in the browser, after the server replaces every EIN-shaped
  (`12-3456789`) and Social-Security-shaped (`123-45-6789`) number with `[number withheld]`. The EIN is always read by
  the patterns on your own machine, never by the AI.
- **Not sent:** the file itself, the company's cap table or any other company data, or who is asking.
- **To:** the Claude API (or the endpoint in `AI_EXTRACT_BASE_URL`), with the server's key. Nothing is logged by
  Equity Ledger. The provider's own data retention terms apply to the request.

## What is kept from the answer

The model must answer in a fixed JSON shape: for each field, a value and the exact text it was read from. The server
keeps a value only when:

- the quoted text appears in the document (ignoring case and spacing),
- the value can be read from that quote: a date in the quote, the same number, the state's name or abbreviation, or the
  text itself,
- the field belongs to the document's type, and it is not the EIN or a withheld number.

Everything else is thrown away, and the review says how many answers were left out. A kept value is tagged **AI · check**
and highlighted, and the place it was found is shown next to it. The pattern reader's values always win over the AI's.
AI values go through the same review, conflict checks and confirmation as any other value; a document imported this way
records which fields the AI read.

## Turning it on

Set these in the server environment (`/etc/equity-ledger.env` with the example setup in `deploy/ibm/`), then restart
the service:

| Variable | Needed | Meaning |
| --- | --- | --- |
| `AI_EXTRACT_API_KEY` | yes | A Claude API key. Without it AI reading is off. |
| `AI_EXTRACT_MODEL` | no | The model. Default `claude-opus-5-5`. |
| `AI_EXTRACT_BASE_URL` | no | Send requests to a compatible proxy instead of the Claude API. |
| `AI_EXTRACT_FALLBACK` | no | `off` turns off the server-side refusal fallback (used only straight to the Claude API). |
| `AI_EXTRACT` | no | `off` turns AI reading off without removing the key. |

Each user can make 20 AI requests per 10 minutes. A document with more than 150,000 characters of text is refused, not
cut short.

## Code

| File | Role |
| --- | --- |
| `app/src/aiFields.js` | What is sent (`prepareText`), the answer schema, and the checks on every answer. Pure. |
| `app/api/_lib/aiExtract.js` | The model call. |
| `app/api/_lib/accounts.js` | `POST /api/account/companies/:id/extract` (owners and admins) and `aiExtract` in `/config`. |
| `app/src/formFill.js`, `app/src/fillFromDoc.js` | Fill from a document: which values go in which form field, and the drawer. |
| `app/src/aiExtract.test.js` | Tests, with a stand-in for the model (part of `npm test`). |
