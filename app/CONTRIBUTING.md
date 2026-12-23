# Working on the app

## Adding a feature

A feature lives in its own module. `main.js` does not change for it.

1. Write `src/<name>Pages.js`. Start it with `// @ts-check`. Export one function that takes the page context
   and returns a `Feature`:

   ```js
   // @ts-check
   /**
    * @param {import('./pageContext.js').PageContext} ctx
    * @returns {import('./registry.js').Feature}
    */
   export function exampleFeature(ctx) {
     return {
       pages: { example: () => `<h1>${ctx.esc(ctx.data.company.name)}</h1>` },
       nav: [{ group: 'Documents', page: 'example', label: 'Example', after: 'reports' }],
       actions: {
         'example-do': (button) => onExample(ctx, button),
       },
       forms: {
         'example-add': (submission) => saveExample(ctx, submission),
       },
     };
   }
   ```

2. List it in `src/features.js`. Order matters only where one navigation entry goes after another feature's.

What a feature may register is described in `src/registry.js`: pages, parents (which navigation entry a detail
page lights up), navigation entries, click actions (`data-act`), form handlers (`data-form`), save messages,
app-wide `click`, `change` and `input` listeners, and command palette entries. Registering the same key twice
throws.

If a feature keeps anything typed or picked between redraws (a module variable, a draft), give it a `reset`: it is
called when another company is opened and on sign out, so that one company's figures never reach the next.

A module gets the app only through the context (`src/pageContext.d.ts`). Do not import `main.js`. If you need
something new from it, add it to the context in `main.js` and to the type.

After an `await` (a confirmation dialog, a request), read `ctx.data` again: the company data may have been
reloaded in the meantime, and a variable taken before the wait would point at the old copy.

A form handler that saves at once returns anything but `false`, and the app redraws and says "Saved." or the
feature's `saved` words. One that returns a promise redraws and reports for itself; it resolves to `true` only when it
saved and wants that confirmation (`settleSubmit` in `src/registry.js`).

Escape every value you put into HTML with `ctx.esc`; the labels, hints and options of the `formKit.js` fields are
plain text and are escaped there. Money goes through `src/money.js`.

`src/pages.test.js` checks that every `data-act` and `data-form` on screen has a handler. It reads the source,
so keep one entry per line, name the functions `on...` for actions and `save...` or `submit...` for forms, and
add the new page to the test.

## The ledger

Calculations read `effectiveLedger(data)` from `src/corrections.js`. Saved entries are never edited or removed; a
`correction` entry says what changed. `checkSave` in `src/ledgerCheck.js` runs in the browser and on the server and
refuses a save that breaks this or holds an entry type it does not know.

A new entry type needs: a line in `ENTRY_RULES` (`src/ledgerRules.js`), replay support in `deriveState`
(`src/model.js`) and a type in the `LedgerEntry` union (`src/types.d.ts`).

## Checks

Run these from `app/`.

| Check | Command |
| --- | --- |
| Lint (the gate: must exit 0) | `npm run lint` |
| Types (must report no errors) | `npm run typecheck` |
| All tests | `npm test` |
| Some tests | `node src/run-tests.js pages money` |

Type checking is per file: it covers files that start with `// @ts-check`, and lint requires that comment in
every file not listed in `eslint-legacy.txt`. Do not add files to that list. The domain types are in
`src/types.d.ts`.

`src/pages.snapshot.json` and `src/moneyOutputs.snapshot.json` freeze what pages show and what the money
calculations return. If a change is meant to alter them, run the test with `UPDATE_SNAPSHOTS=1` and read the
diff before committing it. `DUMP_PAGES=<dir>` writes each rendered page to a file for comparison.
