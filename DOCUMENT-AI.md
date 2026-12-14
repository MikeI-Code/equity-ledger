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
- **To:** the endpoint the server operator chose (below), with the server's key. Nothing is logged by Equity Ledger.
  The provider's own data retention terms apply to the request; with a gateway such as LiteLLM, so do the terms of the
  model it routes to.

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

AI reading speaks to any **OpenAI-compatible chat completions endpoint**, so you choose the model and where the text
goes: a LiteLLM or other gateway in front of the models you already use, OpenAI, OpenRouter, a self-hosted vLLM or
Ollama. The Claude API can also be called directly.

Set these in the server environment (`/etc/equity-ledger.env` with the example setup in `deploy/ibm/`), then restart
the service:

| Variable | Needed | Meaning |
| --- | --- | --- |
| `AI_EXTRACT_MODEL` | yes (OpenAI-compatible) | The model name the endpoint knows, such as a LiteLLM model alias. AI reading is off until it is set. |
| `AI_EXTRACT_BASE_URL` | no | The endpoint's base URL, up to `/v1` (requests go to `{base}/chat/completions`). Default `https://api.openai.com/v1`. Use `https://` unless the endpoint is on a private network. |
| `AI_EXTRACT_API_KEY` | usually | Sent as `Authorization: Bearer …`. Give Equity Ledger its own key, limited to the one model, where the gateway allows it. Leave empty for a gateway that needs none. |
| `AI_EXTRACT_PROVIDER` | no | `anthropic` to call the Claude API directly instead (needs `AI_EXTRACT_API_KEY`; model default `claude-opus-5-5`). |
| `AI_EXTRACT_FALLBACK` | no | `anthropic` only: `off` turns off the server-side refusal fallback. |
| `AI_EXTRACT` | no | `off` turns AI reading off without removing the settings. |

The request asks for structured output (a strict JSON schema). If the endpoint or model does not support that, it asks
again for plain JSON; the answer is checked the same way either way. Choose a model that follows instructions well:
a weak one does no harm, because unsupported values are thrown away, but it will find fewer fields.

Example, a LiteLLM gateway on a private network:

```
AI_EXTRACT_BASE_URL=http://litellm.internal:4000/v1
AI_EXTRACT_MODEL=claude-haiku
AI_EXTRACT_API_KEY=sk-...   # a LiteLLM virtual key allowed only this model
```

Each user can make 20 AI requests per 10 minutes. A document with more than 150,000 characters of text is refused, not
cut short.

## Code

| File | Role |
| --- | --- |
| `app/src/aiFields.js` | What is sent (`prepareText`), the answer schema, and the checks on every answer. Pure. |
| `app/api/_lib/aiExtract.js` | The model call: OpenAI-compatible endpoint or the Claude API. |
| `app/api/_lib/accounts.js` | `POST /api/account/companies/:id/extract` (owners and admins) and `aiExtract` in `/config`. |
| `app/src/formFill.js`, `app/src/fillFromDoc.js` | Fill from a document: which values go in which form field, and the drawer. |
| `app/src/aiExtract.test.js` | Tests, with a stand-in for the model (part of `npm test`). |
