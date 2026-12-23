# Your own Word templates

**Documents > Word templates.** A company uploads its own `.docx` files with fields written as `{{name}}`, then makes
documents from them. The app fills the fields. It writes none of the wording: a legal document says what the uploaded
template says.

## Fields

The page lists the fields for each purpose (grant notice, option agreement, exercise agreement, tender offer notice,
certificate, plan document, other). A field is found even when Word has split it across runs, and takes the formatting of its first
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

## Templates used by the app itself

A template marked for one of these purposes is filled by the server and shown to the holder to read before they act.
Without one, the app's own wording is used, as before.

| Purpose | Where it is used |
| --- | --- |
| Grant notice | with an award offer, and as the document sent for signature from the Offers page |
| Option agreement | with an offer of an ISO or NSO |
| Exercise agreement | with the terms of an exercise request (not a cash-out) |
| Tender offer notice | with a tender offer on the holder page |

A document with a missing value is not filled. An offer cannot be accepted, and an exercise cannot be requested,
while the company's document cannot be produced. The terms the holder signs include the document, so a document that
uses `{{today}}` changes at midnight and the holder is asked to read it again.

## Not supported

Word content controls and MERGEFIELD codes (use `{{name}}`), `.doc` and `.dotx`, and conditional text.

## Where things are kept and the code

Files are stored per company, encrypted on the server (`server/migrations/014_word_templates.sql`; owners and admins
upload, members read), or in this browser in single-user mode. Server limits: 5 MB a file, 300 files a company.
`wordDocs.js` (`inspectTemplate`, `makeDocument`, `templateForPurpose`) is the entry point for other code;
`officeZip.js`, `officeXml.js`, `docxRead.js`, `docxFill.js`, `docxHtml.js`, `xlsx.js` and `csv.js` are the shared
Office file library. Uploaded files are untrusted: sizes and entry counts are limited, document type declarations are
refused and no path inside a ZIP is used as a file path.

A file is also refused when it is far beyond what a real document holds: 8 MB of XML in one part or 16 MB in all
(unpacked), a tag over 1 MB, more than 5,000 fields, or a filled document (values, repeated table rows, footnotes)
over about 8 million characters. List numbers past 780 (letters) or 3999 (roman) cannot be reproduced.
