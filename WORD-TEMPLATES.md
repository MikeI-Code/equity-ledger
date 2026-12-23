# Your own Word templates

**Documents > Word templates.** A company uploads its own `.docx` files with fields written as `{{name}}`, then makes
documents from them. The app fills the fields. It writes none of the wording: a legal document says what the uploaded
template says.

## Fields

The page lists the fields for each purpose (grant notice, option agreement, exercise agreement, certificate, plan
document, other). A field is found even when Word has split it across runs, and takes the formatting of its first
character. An upload is refused, with every reason listed, when it has a field the purpose does not offer, an unclosed
field, macros, embedded objects, tracked changes, DDE or INCLUDE field codes, or links to outside files.

For a vesting schedule, make one table row with `{{vesting.date}}`, `{{vesting.shares}}` or `{{vesting.cumulative}}`.
It repeats once for each date.

A template keeps its versions. A new upload is a new version; earlier files are kept, and a sent document records the
version and the values it was made with. Retiring a template hides it from use.

## Making, previewing and sending

Pick one or many records. A record with a missing value is not filled: the missing fields are named. The result can be
downloaded as Word (singly or as a ZIP) or turned into the app's document form, previewed and sent for signature.

The signed copy has **simplified layout**: headings, paragraphs, lists, tables, bold, italic and signature lines are
carried over; fonts, spacing, indents, images and page breaks are not. A signature page is added at the end. When
content would be lost in a way that changes what the document says (struck text, symbols, equations, endnotes, text the
converter did not reach, characters the PDF font cannot print), sending is blocked and only the Word file is offered.

**Download many at once** on the same page makes the app's built-in option grant notices or share certificates as a
ZIP of PDF files.

## Not supported

Word content controls and MERGEFIELD codes (use `{{name}}`), `.doc` and `.dotx`, and conditional text.

## Where things are kept and the code

Files are stored per company, encrypted on the server (`server/migrations/014_word_templates.sql`; owners and admins
upload, members read), or in this browser in single-user mode. Server limits: 5 MB a file, 300 files a company.
`wordDocs.js` (`inspectTemplate`, `makeDocument`, `templateForPurpose`) is the entry point for other code;
`officeZip.js`, `officeXml.js`, `docxRead.js`, `docxFill.js`, `docxHtml.js`, `xlsx.js` and `csv.js` are the shared
Office file library. Uploaded files are untrusted: sizes and entry counts are limited, document type declarations are
refused and no path inside a ZIP is used as a file path.
