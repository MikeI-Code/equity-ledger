# Design: Strata

## The concept

A cap table is a core sample. Every financing lays a new layer over the ones before it, and the
whole column always adds up to 100%. Equity Ledger is the instrument that reads that sample: one
calibrated scale from 0 to 100, hairline rules, figures set in a monospace, and a single vermilion
index line that marks the point being read. Nothing on screen is decoration; if a mark is there, it
is measuring something.

Every decision below follows from that.

## What follows from it

**One scale, three line conventions.** The same scale appears as the gauge on the Overview and the
ownership table, as the small position bar in each table row, as the holder's slice in the portal,
and turned on its side as the strata chart (ownership over time).

| Mark | Meaning |
|---|---|
| Solid fill | Issued shares. Grey is common, blue is preferred, deeper blues are other preferred classes. |
| Hatched fill | Granted but not exercised (options, RSUs, warrants). |
| Dashed outline | Reserved and unissued (the free part of the option pool). |
| Vermilion line | The index: the position, date or page being read. |

Colour means the kind of security, never the person. Two founders are both grey; a 2px gap and a
name tell them apart. This is why the app has no rainbow pie chart.

**One accent, used only as the index.** Vermilion marks the current reading: the index line on the
gauge, the crosshair on the strata chart, the active page in the rail, the focus ring, a past as-of
date. Primary buttons are monochrome, so the accent never competes with a figure.

**Sections are ruled, not boxed.** A page is a sheet with hairline rules between sections. Cards,
tiles and shadows are gone; only layers that really float (menus, dialogs, the palette) have a
surface and a shadow.

**Figures are instrument readouts.** Every number is set in the monospace with tabular figures,
right aligned, at a condensed width so dense tables stay narrow. Labels are small capitals in the
same face.

**Time is a dial.** The as-of date lives once, in the context bar. Changing it, clicking a day on
the strata chart, or choosing a key date re-reads every page as of that day. A past date turns the
dial vermilion.

**Keyboard first.** `Ctrl/⌘ K` opens a palette of pages, people, records, key dates and actions
(issue shares, record a SAFE, grant an award, export). `G` then a letter jumps to a page, `?` lists
every shortcut, arrow keys walk the gauge holder by holder.

## System snapshot

**Type.** Archivo (variable weight and width) for text; headings use its wider cuts. Martian Mono
(variable weight and width, set condensed) for every figure, label and key cap. Both are
self-hosted under the SIL Open Font License; see `app/src/fonts/` and `NOTICE`.

**Colour.** Dark is the default; light is a full theme, not an inversion.

| Token | Dark | Light | Use |
|---|---|---|---|
| `--bg` | `#0b0c0e` | `#f4f5f6` | The sheet |
| `--surface` | `#111316` | `#ffffff` | Floating layers, inputs |
| `--line` / `--line-strong` | `#20242a` / `#333941` | `#dee1e5` / `#c2c7ce` | Hairlines, scale ticks |
| `--text` / `--muted` | `#eceef1` / `#8a919b` | `#0b0c0e` / `#5a616b` | Ink |
| `--accent` | `#ff5a1f` | `#c63605` | The index mark and focus, nothing else |
| `--vz-common` | `#b9c0ca` | `#5d6672` | Common, issued |
| `--vz-pref-1` | `#4c9aff` | `#1b66e0` | Preferred, issued |

All tokens are CSS variables at the top of `app/src/style.css`.

**Space and shape.** A 4px base (4, 8, 12, 16, 24, 32, 48). Corners are 3 to 8px; graphics are
square. Row height in tables is 36px.

**Motion.** 150ms for hover and state, 220ms for layers. One entrance: the gauge and the strata
chart sweep in from the left when a page opens. `prefers-reduced-motion` turns all of it off.

**Shell.** A slim rail of eight group marks with flyouts (pin it open with `[`), a context bar with
the company, the page, the as-of dial, the palette and the account menu, and the sheet.

## Design direction summary

- Direction: industrial and utilitarian, with editorial discipline in the type.
- DFII: impact 4 + fit 5 + feasibility 4 + performance 5 − consistency risk 2 = 16 − 2 = 14.
- Inspiration: slide rules, vernier calipers, geological core logs, engineering drawings.

## What makes it recognisable

With the logo removed you would still know it by the calibrated ownership strip under a very large
monospaced figure, the hatched and dashed segments, and the single vermilion index line. It avoids
generic admin UI by drawing ownership as a measured scale that the tables and charts share, where a
template would use cards, coloured status pills and a pie chart.

## Accessibility notes

- Text meets WCAG AA contrast in both themes; the accent is darkened in the light theme for this.
- The palette of the ownership graphics was checked for separation under the common forms of colour
  blindness in both themes. The grey for common stock is deliberately neutral, so it sits outside
  the lightness and chroma range a categorical palette would normally keep; hatching, dashing, gaps
  and labels carry the difference, so nothing depends on hue alone.
- Every graphic has a text equivalent next to it (the table it summarises), segments are focusable
  links with full labels, and the gauge can be read with the arrow keys.
- Native `confirm()` and `prompt()` are replaced with themed dialogs that trap focus, close on
  Escape and return focus to the control that opened them.
- Layout holds down to 768px: the rail becomes a slide-in sheet and tables scroll inside their own
  frame with sticky headers.

## Where things live

| File | What it holds |
|---|---|
| `app/src/style.css` | Tokens, both themes, every component |
| `app/src/viz.js` | The gauge, position bar and strata chart (SVG strings, no library) |
| `app/src/ui.js` | Rail, theme, dialogs, drawers, toasts, command palette, shortcuts |
| `app/src/main.js` | The shell and the views |
| `app/src/pane.js` | The master/detail split pane: draggable divider, `?sel=` selection, drawer under 768px |
| `app/src/decisions.js` | The decision record (`data.decisions`): who accepted, rejected or issued what |
