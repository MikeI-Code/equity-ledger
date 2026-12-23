# Spreadsheets: import and Excel export

## Import

**Documents > Import.** For people, share issues, grants, exercises, transfers and leavers.

1. Download the Excel or CSV template. The Excel one has a Help sheet naming each column, a Lists sheet of allowed
   values (classes, plans, award types, relationships, reasons) offered as dropdowns, and, with **Excel with current
   records**, sheets of the people, grants and certificates on record. Only the first sheet is read back.
2. Choose the filled file and press **Check**. Nothing is saved.
3. If any row is wrong, each one is listed with its line number. **Download the file with problems marked** gives the
   whole file back with a Problem column. Correct it and check the same file again: that column is ignored.
4. If every row passes, the page shows every record that will be added and the totals and fully diluted holdings
   before and after. The page shows 200 records; **Download all of them (Excel)** gives every one.
5. **Add all** asks once, then adds everything in one save. If the records changed since the check, nothing is added
   and the new preview is shown.

### All or nothing, once only

- A save the server refuses (a broken rule, a change made elsewhere, view-only access) is taken back in the browser
  too. If the connection is lost, the records stay on screen and are sent when it returns.
- Everything added carries a key made from the file's content (`importKey`). The same rows cannot be added a second
  time, as CSV or Excel, in any order. Once every record of an import has been voided by corrections, the file can
  be added again.
- A row that looks like an entry on record, or like a row higher up, is pointed out before adding. It is not an
  error, because two alike events can both be real.

### Rules

Rows are checked in date order against the same rules as the forms and the server (authorized shares, plan reserve,
vesting, fair market value, what is exercisable). A stakeholder is matched by email or exact name; two records with the
same name are an error, never a guess. Two people may share a name only when both have different email
addresses. Relationship is one of the values the stakeholder form offers. Dates are `YYYY-MM-DD`. A file with an
unknown or missing column is refused whole. A grant priced below fair market value, or with no value on record, needs
a reason in its column. A transfer of a certificate that only a wrong earlier row would create is listed as not
checked, not counted as wrong.

Limits: 5 MB and 200 columns; 2,000 rows for people, issues, grants and exercises, and 200 for transfers and
leavers, which are checked one at a time. Only the first sheet of a workbook is read. Importing people does not
invite them or send anything. Each departure is recorded as the Departure page records it.

The page has its own preview. The document and OCF import drawers review one document's fields or a cap table
reconciliation, which do not fit rows of a file; this page follows them in asking before it writes.

## Export

Excel downloads are offered for every report and the custom report builder; for the ownership table (summary, by
class, detailed, at the date shown); and for the stakeholder list, ledger, funding rounds and Form 3921 figures. In
Excel, numbers, money, percentages and dates are typed cells. In CSV and Excel alike, text that would run as a
formula is kept as text.
