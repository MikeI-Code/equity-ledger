# Equity Ledger

An open-source cap table for startups and founders. Every view (ownership, vesting, certificates,
reports, round models and exit payouts) is worked out from one dated, append-only ledger of
transactions. You can run it yourself, keep your data on your own server, and read exactly how each
number is calculated.

> Equity Ledger is a tool, not a lawyer. Read [Before you rely on this](#before-you-rely-on-this) before you use it for real records.

## Why I built this

Running the equity side of a startup took me three tools, and none of them talked to each other.
One kept the cap table. Another sent out quick agreements and other documents for signature. A
third held my incorporation documents and handled issuing stock. Every grant, SAFE or new hire
meant copying the same names, share counts and dates between them, then checking that they still
agreed. When they didn't, I had to work out which one was right.

Each of these things is a view of the same facts: who owns what, under which document, since
when. So I built one place for all of it. Equity Ledger keeps a single dated ledger of every
transaction. The cap table, certificates, vesting, round models and exit payouts are all worked out
from that ledger. The documents (founder stock purchases, 83(b) elections, option grants, board
consents, SAFEs and financing forms) are drafted from the same records and signed in the app. A
signed document lands back next to the transaction it belongs to.

The day I moved my own company in, the point made itself. I pulled the cap table from one tool
and the incorporation record from the service that formed the company. The cap table said my
founder shares were fully vested. The incorporation record said they vested over four years with a
one-year cliff. Neither tool knew the other existed, so neither could tell me they disagreed, and
the difference matters for the 83(b) election and for any future diligence. Equity Ledger flagged it
on import, and the stock purchase agreement settled it.

So Equity Ledger is built to take data in from the tools you already use: an Open Cap Table Format
export, an incorporation record and its documents, signed envelopes, or scanned PDFs. It checks
them against each other and against the signed documents, shows you where they disagree, and changes
nothing until you accept it. When you need to send records to your lawyers or investors, it packages
them with a fingerprint for every file.

It is open source because the people who need this most, early founders, are the ones who can
least afford three subscriptions and least want their ownership records locked inside someone
else's product. Read [Before you rely on this](#before-you-rely-on-this): this is a tool, not a lawyer.

## What it does

- **Cap table and ledger:** issue shares, grant awards, exercise, transfer, cancel, terminate and
  record SAFEs and convertible notes. See ownership by holder and by class, outstanding and fully
  diluted, as of any date. Prepare issuances as draft sets and issue them in one step. Track equity
  promised to people still in a waiting period, such as new advisors, apart from what is issued. Numbered share
  certificates, with surrender and reissue.
- **Valuation workbench:** draft estimates of common stock value (option-pricing backsolve from the
  latest priced round, probability-weighted scenarios, a hybrid, Finnerty and Chaffe marketability
  discounts, revenue/EBITDA and DCF cross-checks, and an early-stage path for companies with no
  priced round), a printable draft report and a zip data package for an independent appraiser. It
  never presents anything as a 409A valuation; only a value recorded as an independent appraisal is
  labelled that way. Option grants below the fair market value in effect need a typed reason. See
  [VALUATION.md](VALUATION.md).
- **Equity awards:** stock options (ISO/NSO), RSUs, RSAs, SARs and warrants, with plans and pools,
  vesting with cliffs, and single- or double-trigger acceleration. Founder restricted stock carries the same
  acceleration terms (percent, the window before and after a sale, the qualifying terminations), so a repurchase
  option that lapses on a sale or a termination after one is applied to the vested count and to what the
  company can still buy back.
- **Changes after the grant:**
  - **Leaving:** record a departure with its reason (including death or disability), preview what is cancelled, held
    or still exercisable, and reverse it if it was wrong. Exercise windows come from the departure, the grant or the
    plan (90 days if none says), vested options lapse when the window closes, and a plan can be set not to take lapsed
    options back. A second departure cannot reopen a window; correct the recorded one.
  - **Splits, conversions and repricing:** stock splits and reverse splits, preferred converting into common, and
    repricing an option with its reason and approval. A split never takes away units that had vested: restricted
    stock that is split and then partly transferred is vested as a whole and then divided, and an award with
    performance conditions is rounded once, on its time and condition units together.
  - **Exercise and awards:** net and early exercise, cash-out of units, performance conditions (results up to 100%),
    offers that are accepted or declined, board approvals and phantom units.
  - Preferred stock counts towards ownership and fully diluted figures as the common it converts into. Share counts
    are shown as held. Converted stock keeps its earlier QSBS holding period.
  - "Value at last round price", a round's post-money and the equity statement use the preferred price per common
    share it converts into (price divided by the conversion ratio), applied to shares counted as common.
- **Modelling:**
  - Priced rounds with an option-pool top-up and SAFE/note conversion. Post-money SAFEs convert as
    the YC post-money SAFE defines it.
  - Exit payouts with liquidation preferences by seniority, participation and caps, conversion when
    it pays more, in-the-money options, and outstanding SAFEs and notes.
  - A probability-weighted common-stock value estimate.
  - Anti-dilution by class (broad-based, narrow-based, full ratchet; pay-to-play is not modelled) and a pro forma
    cap table for chosen conversions and exercises. See [MODELLING-AND-EXPENSE.md](MODELLING-AND-EXPENSE.md).
- **Compliance and tax:** 409A history and expiry, stock-comp expense (Black-Scholes), the ISO
  $100K rule, Form 3921 data, QSBS holding periods, Rule 701 limits, a Delaware franchise tax
  estimate by both methods, and a deadlines calendar. Expense reports (ASC 718 and IFRS 2) with stored
  assumptions and locked periods, for an accountant to review. Data health warns when a recorded exercise payment no longer matches the price
  in force, for example after a repricing is corrected. Removing or correcting an entry is checked against the
  records as they are when you answer, so a change that arrived while a question was open is kept. A removal asks
  again if the payment figures changed; a correction of an entry that changed meanwhile is not saved and has to be
  entered again.
- **Offers and approvals:** send a set of draft grants to the board, keep the consent on each grant, and offer an
  award to its holder with a last date to accept. Holders accept or decline in the portal ([PORTAL.md](PORTAL.md)).
- **Exercise, payment and cash-out:** holders sign an exercise or cash-out request in the portal; an admin approves,
  confirms the payment, and only then are shares issued or the payout recorded. Payment deadlines cancel on their own.
  The app records payments; it never moves money ([PORTAL.md](PORTAL.md)).
- **Documents:** certificates, grant notices, board and stockholder consents, investor updates and
  agreement templates. Includes the YC post-money SAFE and Series Seed forms (see [NOTICE](NOTICE)).
  E-signature works through a self-hosted [SignuDoc](https://github.com/NYLLON-SOFTWARE/signudoc).
- **People and access:** stakeholder records, duplicate detection and merging, and a holder portal
  where stakeholders can sign in and see their own holdings.
- **Data:** reports (including award offers and exercise payments), a report builder, CSV export, and Open Cap Table Format (OCF) export and import
  (a `.ocf.zip` or loose JSON, previewed and reconciled before anything is saved; see [IMPORT.md](IMPORT.md)). The OCF
  export is a draft, so validate it against the OCF schema before you rely on it.
  The OCF export has no object for award offers or board approvals. A tender buyback is written as a stock
  repurchase; importing such a file reports the repurchase as skipped, as the ledger can only import repurchases of
  unvested restricted stock.
- **Document import:** upload a PDF or image (an EIN letter, certificate of incorporation, registered, resident or
  statutory agent notice, state annual report or statement of information, certificate of good standing, franchise tax
  notice, bylaws, board or stockholder consent, stock purchase agreement, 83(b) election, SAFE or signed FAST advisor agreement). The
  text is read in your browser (OCR for scans), the type is detected, fields are extracted with the sentence they came
  from, and you review and edit them. Proposed changes and conflicts are shown, and nothing is applied until you confirm.
  The original is filed under Documents (encrypted per company on the server, or in IndexedDB in a browser-only
  account). The EIN is masked by default and left out of exports and holder portal data; see [IMPORT.md](IMPORT.md).
- **Fill from a document:** the Company profile's Details and Registered agent forms (and Settings > Company) take a
  document and fill in what it states: legal name, state, file number, incorporation date, EIN, address, and the agent's
  name and address. You see each value and where it was found; a value that differs from the form starts unticked, and
  nothing is saved until you press Save.
- **AI reading (optional):** when the server is pointed at a model (any OpenAI-compatible endpoint, such as a LiteLLM
  gateway, or the Claude API), both screens can ask it for the fields the text
  patterns missed. Tax ID and Social Security numbers are withheld from what is sent, and a value is kept only if it
  quotes text that is really in the document. Off by default; see [DOCUMENT-AI.md](DOCUMENT-AI.md).
- **Document packages:** pick documents from every source (generated documents, uploaded originals, signed
  documents with their certificates, reports, the OCF export, valuation reports), filter by stakeholder, round,
  formation or signed, and download one zip with a printable index, `index.csv` and a manifest of SHA-256 hashes.
  Originals go in unchanged and the EIN is left out unless you tick a box. Each package is kept in a disclosure history
  with its downloads; in server mode you can make expiring, revocable per-recipient share links. The old data room is now
  the "Investor data room" preset. Owners and admins only; see [PACKAGES.md](PACKAGES.md).
- **Signed envelope import:** bring completed e-signature envelopes from another SignuDoc instance into the record,
  by uploading the signed PDF and certificate (or a zip of several) or, in server mode, by pulling them read-only with
  an API key. Each signed PDF's SHA-256 is checked against the hash in its certificate and flagged plainly when it does
  not match; the originals are stored unchanged and encrypted with their provenance, re-imports are skipped, and ledger
  changes go through the usual review. Owners and admins only; see [SIGNED-IMPORT.md](SIGNED-IMPORT.md).
- **Formation record import:** bring in the export from a company formation service: the record (JSON, pasted,
  uploaded or staged by an assistant) and its document set (PDFs, a zip, zips inside a zip, or the extracted folder).
  The record becomes proposals for the company profile, officers and directors, founder shares with vesting, and an
  option pool you must confirm; vesting for a founder issuance already on the ledger is proposed as an update, not a
  duplicate. Acceleration language in a founder's purchase agreement (single or double trigger, percent, window)
  is read and proposed with the vesting update, quoting the sentence. Documents are matched to the record, classified, read, cross-checked and filed encrypted and unchanged,
  with a plain checklist (never a legal opinion) and a "Formation documents" package preset. Date of birth and phone
  numbers are never read. Owners and admins only; see [FORMATION-IMPORT.md](FORMATION-IMPORT.md).
- **AI assistant access (MCP):** a Model Context Protocol server lets an assistant on your own machine read a
  company's cap table and stage imports as drafts. It uses personal access tokens scoped to one company, and
  nothing changes until an owner or admin accepts the draft in the app (see [MCP.md](MCP.md)).
- **API, single sign-on and currencies:** keys for a read API that can also stage drafts ([API.md](API.md)),
  optional OpenID Connect sign-in for people already invited ([ACCOUNTS.md](ACCOUNTS.md)), a reporting currency
  with recorded exchange rates ([CURRENCY.md](CURRENCY.md)) and tender offers answered in the holder portal
  ([PORTAL.md](PORTAL.md)). Form 3921 figures download as a CSV; the app does not file the form. There are no HR or
  payroll connections and no e-filing: they need outside accounts.
- **Your own Word templates:** upload `.docx` files with `{{fields}}`, fill them for one record or many, download or
  send for signature after a preview; see [WORD-TEMPLATES.md](WORD-TEMPLATES.md).
- **Spreadsheets:** check and import people, issues, grants, exercises, transfers and leavers, and download reports
  as Excel; see [SPREADSHEETS.md](SPREADSHEETS.md).

## Screenshots

All screenshots use the built-in example company; the people and figures are fictional.

![Overview with the ownership scale](docs/screenshots/10-overview-light.png)

| | |
|---|---|
| ![Ownership table](docs/screenshots/20-ownership-light.png) | ![Command palette](docs/screenshots/60-palette-light.png) |
| Ownership table | Command palette (Ctrl/⌘ K) |
| ![Grants and awards](docs/screenshots/40-grants-light.png) | ![Documents and signatures](docs/screenshots/30-documents-light.png) |
| Grants and awards | Documents and signatures |
| ![Fundraising](docs/screenshots/50-fundraise-light.png) | <img src="docs/screenshots/90-tablet-overview-light.png" alt="Tablet layout" width="360"> |
| Fundraising | Tablet layout |

## Before you rely on this

> [!WARNING]
> **You probably should not keep your own cap table.** Most companies are better served by their
> lawyers, a transfer agent or a commercial equity-management service. You may use Equity Ledger in
> their place, but **entirely at your own risk**. Your attorneys, auditors, investors, an acquirer, the
> IRS or a court may not accept its output as a record of fact. Read
> [Before you rely on this](#before-you-rely-on-this) first.

Equity Ledger is software, not legal, tax or accounting advice, and no one involved in it is acting
as your lawyer, accountant or transfer agent.

- **Get professional help.** Cap table mistakes are expensive and often surface at the worst time:
  a financing, an acquisition, an IPO, or a tax audit. Fixing them can mean re-papering grants,
  board ratification, tax penalties for employees, or a lower price. If you can, have counsel or a
  commercial provider keep your records, or at least review them regularly.
- **This is not the record of fact.** Your signed documents govern: the certificate of
  incorporation, board and stockholder consents, stock purchase and option agreements, SAFEs, notes
  and certificates. If the app disagrees with them, the documents win. Your attorneys or anyone
  doing diligence may refuse to treat the app's reports as authoritative and may rebuild your cap
  table from the documents themselves.
- **The legal duty stays with your company.** Corporate law (for example Delaware's DGCL §§ 219
  and 224) requires a company to keep an accurate stock ledger. Using this software does not meet
  that duty for you. Equity Ledger is not a registered transfer agent and makes no claim of
  compliance with securities, tax, privacy or record-keeping rules.
- **Numbers are estimates.** Valuations, 409A estimates, SAFE and note conversions, exit
  waterfalls, acceleration, stock-comp expense, franchise tax and other tax figures follow stated
  conventions. Your documents or your advisers may use others. Check every number before you act
  on it.
- **Templates are starting points.** Bundled forms must be reviewed by a lawyer for your situation.
  Third-party forms keep their own licenses and terms (see [NOTICE](NOTICE)).
- **E-signatures have limits.** Electronic signatures are not valid or appropriate for every
  document or jurisdiction. Some filings, such as an 83(b) election mailed to the IRS, have their
  own rules and deadlines that the software cannot meet for you.
- **You run it and you secure it.** If you self-host, backups, access control, updates, encryption
  keys and incident response are your responsibility. Lose the data encryption key and the data is
  gone. In browser-only mode, clearing site data deletes your company.
- **No warranty, no liability.** The software is provided "as is", without warranty of any kind,
  and the authors are not liable for any loss arising from its use (see sections 7 and 8 of the
  [LICENSE](LICENSE)).

If you accept these risks, Equity Ledger can stand in for commercial cap table software. Keep the
signed documents, keep exports, and have counsel review your records before a financing, a sale or
a tax filing.

## Two ways to run it

| Mode | Where data lives | Use it for |
|---|---|---|
| **Browser only** (static files) | The browser's local storage, on one device | Trying it out, private modelling |
| **Server** (`app/server/serve.mjs` + Postgres) | Your server. Company data is encrypted at rest (AES-256-GCM) | Real use: several users and companies, holder portal, signing |

In browser-only mode, clearing the browser's site data deletes your company. Use **Export** often,
or run the server mode.

## Quick start

You need Node.js 22 or newer.

```bash
git clone --recurse-submodules https://github.com/MikeI-Code/equity-ledger.git
cd equity-ledger/app
npm ci
npm run dev
```

Open the address Vite prints, create an account and choose **Load example company** to explore
with sample data.

To run with the server-side account API in development, start `npm run bridge` in a second terminal.

```bash
npm test     # runs every test file under UTC, New York, Los Angeles and Auckland time
npm run build
```

## Deploying

- [ACCOUNTS.md](ACCOUNTS.md): server mode, accounts, companies, roles and encryption keys.
- [MCP.md](MCP.md): connecting an AI assistant (access tokens, tools, security model).
- [DOCUMENT-AI.md](DOCUMENT-AI.md): turning on AI reading of uploaded documents, and what is sent.
- [PORTAL.md](PORTAL.md): the holder portal, what holders and investors may see (value view, cap table level,
  downloads, beneficiaries), its environment variables and security decisions.
- [NOTICES.md](NOTICES.md): emails to holders and the team, announcements and scheduled reports.
- [SIGNING.md](SIGNING.md): deploying SignuDoc and connecting it for e-signatures.
- [`deploy/ibm/`](deploy/ibm/): an example single-server setup (Ubuntu, Postgres, Tailscale-only
  access). Put your own SSH public key in `cloud-init.yaml` before you use it.

## How the numbers are calculated

The app's **How it works** page explains each method in plain language, and the code is in
[`app/src/model.js`](app/src/model.js), written as pure functions with tests next to them in
[`app/src/model.test.js`](app/src/model.test.js). Where a calculation follows a convention (for
example how a SAFE converts, or how options are treated at an exit), the code comment and the How it
works page say which one. If you find a result that disagrees with your documents, please open an
issue with the inputs.

## Contributing

Issues and pull requests are welcome. Please:

- add or update tests for any change to a calculation, with the expected value worked out
  independently (by hand or from the governing document), not copied from the app's output;
- make sure `npm test` passes in all time zones;
- keep the third-party form text unchanged (see [NOTICE](NOTICE)).

## Security

Please report security issues privately through GitHub's **Report a vulnerability** button on the
repository's Security tab, not in a public issue.

## License

Equity Ledger is licensed under the [Apache License 2.0](LICENSE). Some bundled legal forms are
under their own licenses. See [NOTICE](NOTICE).

Equity Ledger is an independent project. It is not affiliated with or endorsed by Y Combinator,
Cooley LLP, Fenwick & West, or any equity-management provider.
