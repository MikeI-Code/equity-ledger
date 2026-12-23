# Spreadsheets: import and Excel export

## Import

**Documents > Import.** For people, share issues, grants, exercises, transfers and leavers.

1. Download the Excel or CSV template. The Excel one has a Help sheet naming each column.
2. Choose the filled file and press **Check**. Nothing is saved.
3. If any row is wrong, each one is listed with its line number, and **Download the wrong rows** gives them back with
   the reason. Nothing can be added until the whole file passes.
4. If every row passes, the page shows what will be added. **Add all** adds it in one save.

Rows are checked in date order against the same rules as the forms and the server (authorized shares, plan reserve,
vesting, fair market value, what is exercisable). A stakeholder is matched by email or exact name; two records with the
same name are an error, never a guess. Two people may share a name only when both have different email
addresses. Relationship is one of the values the stakeholder form offers. Dates are `YYYY-MM-DD`. A file with an unknown or missing column is refused
whole. A grant priced below fair market value, or with no value on record, needs a reason in its column.

Limits: 5 MB and 200 columns; 2,000 rows for people, issues, grants and exercises, and 200 for transfers and
leavers, which are checked one at a time. Only the first sheet of a workbook is read. Importing people does not
invite them or send anything. Each departure is recorded as the Departure page records it.

## Export

Every report, including those made in the report builder, downloads as CSV or Excel. In Excel, numbers, money,
percentages and dates are typed cells. In both, text that would run as a formula is kept as text.
