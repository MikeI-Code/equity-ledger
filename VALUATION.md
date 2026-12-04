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
material event since the last value (priced round, SAFE of $250,000 or more, tracked revenue moving 50% or more),
and grants priced below the value in effect when they were made.

## Appraiser package

One zip: `package.json` (everything), `cap_table.csv`, `share_classes.csv`, `financing_history.csv`,
`options_warrants.csv`, `safes_notes.csv`, `prior_fair_market_values.csv`, the draft run files and a README. The
company tax ID is left out unless you tick the box.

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
