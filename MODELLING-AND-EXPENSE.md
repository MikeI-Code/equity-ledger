# Anti-dilution, pro forma cap table and expense reports

How the figures are worked out, what is assumed and what is left out. All of it is an estimate from the records and
the inputs you give. It is not legal, tax or accounting advice. **An accountant must review every expense report**,
and your counsel should check any anti-dilution or conversion figure against the charter and the instruments.

## Anti-dilution (round model)

Each preferred class can carry one term, set on the round page: none, broad-based weighted average, narrow-based
weighted average or full ratchet. It applies when a round's price is below the class's conversion price.

- Weighted average: `CP2 = CP1 x (A + B) / (A + C)`. B is the new money divided by CP1, C the shares the new money
  buys. A is, for broad-based, the common outstanding with preferred as converted, options and warrants; for
  narrow-based, the outstanding preferred as converted.
- Full ratchet: CP2 is the new round's price.
- The extra shares come from a higher conversion ratio; the issue price and liquidation preference do not change.
  Several classes are solved together, because each one's extra shares move the round price.
- Closing a down round here records an `anti_dilution` entry per adjusted class. An adjustment for a round closed
  elsewhere can be recorded by hand.

Not modelled: pay-to-play, carve-outs (excluded issuances), price floors, and waivers.

## Pro forma cap table

Choose which outstanding SAFEs and notes convert and which warrants and awards are exercised or settled, on a date.
It is compared with today's table, can be saved and exported as CSV, and records nothing.

- A SAFE's price is the one typed; otherwise the lower of the cap price (cap divided by fully diluted shares
  including the converting shares) and the discounted price per share. A note adds simple interest to the date.
- Converted shares count one for one as common. It does not apply a priced round, a pool top-up or anti-dilution:
  use the round model for those.
- A cash exercise moves options to shares. A net exercise keeps back the shares that cover the price. A SAR issues
  its gain in shares. Units typed beyond what is exercisable are treated as vested. Phantom units are cash and are
  not listed.

## Expense reports

The quick estimate on the compliance page is unchanged. The reports are separate, saved with the company, and keep
their own assumptions.

### Value of a unit at grant

- Options, SARs settled in shares and included warrants: Black-Scholes with a continuous dividend yield, or a value
  less price, or a fair value entered from another model (lattice or Monte Carlo).
- Stock units: the share value, discounted by the dividend yield over the term. Restricted stock: share value less
  price paid.
- Starting assumptions: the recorded share value in force at grant; the report's volatility, rate and yield; the
  simplified term (average of the unit-weighted time to vest and the contract life, from grant; for stock units,
  the time to vest). Saving stores them per grant.
  Each row has a "reviewed" mark and a source note. The simplified term is only allowed in some circumstances:
  confirm it.

### Recognition

- Attribution is by calendar day to each vest date. Nothing is booked before the grant date. Under ASC 718 service
  starts no earlier than the grant date: when vesting began before it, only units already vested are recognised at
  once and the rest is spread from grant. Under IFRS 2 it starts with vesting and is caught up at grant. If an award
  has an earlier service inception date under ASC 718, adjust by hand.
- ASC 718: straight-line for service-only awards, never below the value already vested, or graded by tranche.
  Awards with a performance or market condition are always by tranche.
- Forfeitures: as they happen, or an estimated yearly rate applied to unvested tranches and trued up to what
  happens.
- Performance conditions: expensed only while assessed probable, at the expected payout, with a catch-up. The
  recorded outcome replaces the assessment. Market conditions: the cost is recognised whether or not the condition
  is met, using the entered fair value.
- Departure: unvested cost is reversed. Vested awards that later lapse are not reversed.
- Units given up while still in service: treated as a cancellation (the rest recognised at once) unless marked as a
  forfeiture.
- Acceleration: the remaining cost of the accelerated units is recognised on the acceleration date.
- Repricing: incremental cost is the new value less the old, both at the repricing date; vested units at once,
  unvested over the remaining service (on one line when the report is straight-line).
- Cash-outs: cash paid above the value of what was bought back is further cost.
- A stock split does not change any cost.

### Differences under IFRS 2

The report applies: every tranche attributed separately, forfeitures estimated (with the report's rate), and the
equity account named a share-based payment reserve. Not applied: IFRS 2's own rules on modifications that reduce
value, cancellations by the employee, group settlements, and tax withholding settled in shares.

### Locked periods

Locking keeps the figures of ended periods, the assumptions and the settings of that moment. Later changes to the
records or assumptions show as an adjustment in the first open period. The server refuses a save that changes or
removes a lock, deletes a report that has one, or changes its start date or period length. It does not recompute
the figures of a newly added lock.

### Output

Expense by award and by cost centre (the stakeholder's cost centre) per month, quarter or year; a journal entry
summary; an opening-to-closing roll-forward of cumulative cost; a disclosure table with option and unvested
roll-forwards, unrecognised cost and assumption ranges; CSV exports.

### Not covered

Fiscal years that do not follow the calendar (periods are calendar months, quarters and years), income tax and
deferred tax, payroll taxes, liability awards (phantom units and cash-settled SARs are listed, not
measured), restricted share issues made outside an award plan (counted and reported), awards to non-employees as a
separate class, earnings per share, private-company elections (calculated value, intrinsic value for liability
awards) and the other disclosures a set of accounts may need.
