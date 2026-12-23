# Currency

A company keeps its records in one **reporting currency** (US dollars unless chosen otherwise). Totals, prices and
reports are in it.

## Deals in another currency

Under **Company > Currency**:

1. Record the exchange rate you used and where it came from. A rate is always the number of reporting units for one
   unit of the other currency. The app fetches no rates.
2. Record the deal: shares bought, or a SAFE. The latest rate on or before the date of the deal is used.

The ledger entry keeps the original currency and figure, the rate and the rate's date, beside the converted figure:

```json
{ "type": "issue", "price": 1.62, "fx": { "currency": "EUR", "original": 1.5, "rate": 1.08, "rateDate": "2024-01-01" } }
```

The browser and the server both refuse an entry whose figure is not the original times the rate. A price is rounded to
six places and an amount to the cent. The rate is copied into the entry, so removing or adding rates never changes
what was recorded. To fix a wrong rate, void the entry and record it again.

Once a converted entry exists the reporting currency cannot be changed. Before that, changing it relabels the figures
already recorded. It does not convert them.

## Limits

- Deals in another currency can be shares bought and SAFEs (and buybacks, in the data). Grants, exercise prices and
  notes are recorded in the reporting currency only.
- Spreadsheet, OCF and assistant imports cannot carry a currency record.
- The valuation (409A) screens and their report are written for US dollars and keep the dollar sign.
- Locked expense report figures are not converted either: changing the reporting currency relabels them too.
- CSV and Excel downloads hold plain numbers in the reporting currency, without naming it.
- The app gives no accounting advice on gains or losses from exchange rates.
