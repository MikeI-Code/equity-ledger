# Valuation workbench

The workbench prepares **draft estimates** of common stock value and a data package for an independent
appraiser. Every screen, report and file it produces is marked "DRAFT ESTIMATE, NOT A 409A VALUATION".
It does not determine safe-harbor status and is not tax or legal advice.

Code: `app/src/valuation.js` (pure engine), `valuationReport.js`, `valuationUi.js`, `zipWrite.js`.
Tests: `app/src/valuation.test.js`.

## Conventions

- Dates are `YYYY-MM-DD` strings; day arithmetic uses a civil-calendar day count (no `Date` objects), so
  results do not depend on the time zone. Year fraction = actual days / 365.
- Rates, volatilities and probabilities are fractions. Discounting is annual compounding, PV = X / (1 + r)^t.
- Rounding happens once at the end: dollars to cents, per-share values to 4 decimals, fractions to 6
  decimals; halves round away from zero.

## Methods

**Breakpoints.** Let p be the value per common share and V(p) the equity value at which common is worth p.
V(p) = common·p + Σ pay_class(p) + Σ n_j·max(p − K_j, 0), where non-participating preferred pays
max(pref, asConv·p), participating pays pref + asConv·p, and capped participating pays
max(min(pref + asConv·p, cap), asConv·p). Below V(0) (the total preference) preferences are paid by
seniority, pari passu within a rank. Above it, the sharing of each extra dollar changes at option and warrant
strikes, preferred conversion points, and participation caps. Exercise cash is built in (options join at their
strike with no jump). SAFEs and notes can be included as a non-participating claim for the purchase amount
(notes rank first) that converts at its cap.

**OPM allocation.** Each segment [lo, hi) is a call spread:
value_i = Σ_segments slope_i · (Call(E, lo) − Call(E, hi)), Call = Black-Scholes call on equity value E with term T,
risk-free rate r and volatility σ. Values sum to E.

**Backsolve.** Bisection on E until the chosen preferred class is worth its round price per share within a
relative tolerance of 1e-9 (the value per share rises monotonically from 0 to infinity, so one root exists).

**Forward OPM.** The same allocation at an equity value you enter.

**PWERM.** For each scenario: common value per share at the event (sale or dissolution through the existing exit
payout; IPO with every preferred class converting and options exercising), discounted at the chosen rate, weighted
by probability. Probabilities must add to 100%.

**Hybrid.** w·PWERM + (1 − w)·OPM, before the marketability discount.

**Marketability discount.** Finnerty (2012) average-strike put:
D = e^(−qT)·[N(v√T/2) − N(−v√T/2)], v²T = σ²T + ln[2(e^(σ²T) − σ²T − 1)] − 2 ln(e^(σ²T) − 1).
Chaffe (1993) protective put: Black-Scholes at-the-money European put value as a share of the stock price.
Choose either, their average, or enter a percentage.

**Asset approach (net asset value).** For companies with no revenue yet. Equity value = total assets minus total
liabilities, at fair value from your books (it must come out above zero). A company with only common stock divides
that by common shares fully diluted (common outstanding plus options and warrants outstanding). With preferred stock
or SAFEs the equity value goes through the same breakpoint allocation as the option-pricing method. The marketability
discount is then applied. It ignores earning power, so it is a reference point, not a market view. Inputs are checked
with the same `ValuationError` pattern (codes `nav_assets`, `nav_liabilities`, `nav_equity`, `nav_shares`).

*Asset schedule (optional).* Instead of two totals you can list line items; the schedule replaces the totals. Each line
has a type, description, amount and a treatment (default, include or exclude). Defaults: a provisional patent
application is included at its cost to file (drafting, filing fees, inventor time), with its filing date and the
12-month lapse date shown, and is excluded by default, with a warning, once lapsed with no nonprovisional filed; cloud
credits are excluded (they lower future spending, cannot be sold and lapse if unused); free software licenses and
startup program subscriptions are excluded (a service, not an owned asset); other assets and liabilities are included.
The report and the appraiser package list every line with its treatment and note, and say these are draft treatments for
the appraiser and the accountant to confirm.

**Cross-checks.** Revenue or EBITDA multiple × metric − net debt; DCF with end-of-year cash flows and a Gordon
growth or exit-multiple terminal value. Shown beside the result, never mixed into it.

**Sensitivity.** Value per share after the discount for volatility (±10 and ±20 points) by term (±1 and ±2 years).

**Early stage.** With no priced preferred round a backsolve is impossible (no transaction price to calibrate to).
The workbench shows an asset approach (net assets) or cost approach (capital invested), and lists what is needed
to go further.

## Recording a value

A run becomes a recorded fair market value only through "Record as FMV…", where the type must be chosen:
independent appraisal (appraiser and report date required; shown as a 409A with a 12-month expiry from the report
date), board determination, or internal estimate (both labelled "not a 409A valuation"). Records made before types
existed keep working and are shown as "Recorded before types were tracked". Board and internal records are not
exported as 409A valuations in the OCF export.

ISO, NSO and SAR grants whose strike is below the value in effect on the grant date, or made when no value is in
effect (none recorded, expired, or made out of date by a priced round), are blocked unless a reason of at least a
few words is typed; it is saved on the grant as `fmvOverride`. Alerts cover an expiring or expired value, a
material event since the last value (priced round, SAFE of $250,000 or more, tracked revenue moving 50% or more, or an
event you record), and grants priced below the value in effect when they were made.

**Recorded events.** From the Valuation page you can record an acquisition offer received, a secondary sale of common
stock, a significant change in outlook or forecast, or a missed major milestone, each with a date and a short note.
They are kept in company data as `valuationEvents` (defaulted to an empty list by `normalizeData`). An event dated after
the value in effect, and on or before the as-of date, raises the "material event since the last value" alert, naming it.

**Approaching an IPO or sale.** A company setting (`valuationSettings.ipoApproaching`, `refreshMonths`) with a refresh
interval of 12 months (default), 6, 3 or 1. Board and internal values stop being current after that interval, and the
expiry alerts and grant checks use it. An independent appraisal keeps its 12-month current period; instead an alert
recommends a refresh once the shorter interval has passed since its report date.

## Appraiser package

One zip: `package.json` (everything), `cap_table.csv`, `share_classes.csv`, `financing_history.csv`,
`options_warrants.csv`, `safes_notes.csv`, `prior_fair_market_values.csv`, the draft run files and a README. The
company tax ID is left out unless you tick the box.

Before a package or report can be prepared the company must answer, yes or no, "The forecast in this package is the one
the board uses to run the business". The package (`dataPackageQuestions` in `package.json`, `data_package_questions.csv`,
the README) and the draft report state whether it was confirmed; if not, they show a warning that a different forecast
from the board's can undermine the valuation. Optional answers: options expected to be granted in the next 12 months,
comparable public companies (five or more is typical), expected timing of a sale or IPO, and significant events since the
last valuation (filled in from the recorded events, editable). Answers are saved in `valuationSettings.package`.

## Guidance shown in the workbench

Common stock is not worth a fixed percentage of the preferred price; aiming for the lowest possible value moves tax risk
onto employees; a strike price above the value in effect is fine and below it is the problem; use the forecast the board
actually uses.

## Assumptions and limitations

- Volatility, term, discount rate, probabilities and the marketability discount are judgments.
- One exit date and lognormal equity value; side letters, redemption, dividends, anti-dilution and pay-to-play
  terms are not modeled. All outstanding options and warrants are treated as exercisable when in the money,
  vested or not; unissued plan reserve is excluded.
- The marketability models are not a substitute for empirical studies.
- Treas. Reg. §1.409A-1(b)(5)(iv)(B)(2) presumes reasonable three kinds of valuation: an independent appraisal
  within 12 months, a qualifying formula valuation, and (for illiquid start-up stock) a written report by a
  suitably qualified person made reasonably and in good faith. This draft is none of them. The regulation itself
  controls; consult your advisers.
