# Emails, announcements and scheduled reports

Company owners and admins manage these under **Documents > Emails and updates**. They need server accounts
(ACCOUNTS.md), the holder portal for anything sent to holders (PORTAL.md), and email set up (PORTAL.md, "Email
notifications"). Run `node server/migrate.mjs` before starting a new version (`015_notices.sql`).

Sending happens in `server/serve.mjs`, shortly after it starts, then every hour, and a few seconds after an event.
A serverless deployment serves the settings and announcements but sends nothing on a schedule.

## What can be sent

| Kind | To | Starts |
| --- | --- | --- |
| Vesting notice, on the day units or restricted shares vest | holder | off |
| Award offer sent; offer expired | holder | off |
| Reminder to answer an offer (days before it expires: 7 and 2) | holder | off |
| Exercise window closing (days before: 30, 7 and 1) | holder | off |
| Exercise payment due, completed, cancelled | holder | off |
| Cash-out decision | holder | off |
| Equity statement: monthly, quarterly or yearly | holder | off |
| Company announcement, if "Also email them" is ticked | holder | off |
| Answer to an exercise request | holder | on (sent before this existed) |
| A holder asked to exercise | owners and admins | on (sent before this existed) |
| Offer accepted or declined, payment reported, cash-out asked | owners and admins | on |
| Scheduled report | chosen members | on; nothing goes until a schedule is made |

Holders can switch off vesting notices, offer reminders, window reminders, statements and announcements on their
holder page. Messages about an offer or about their own request cannot be switched off by the holder.

## Rules

- No email holds a share count, price or value, or the title or text of an announcement. It says that something is
  ready and links to the app. Dates of deadlines are included.
- Holder email goes only to the address of that person's holder portal account for that company. No account, no
  email. Removing someone's portal access stops it.
- Switching a kind on does not send history: only what is dated from that day (deadlines still ahead count).
- A day missed because the server was off is caught up for 7 days.
- Each email is claimed before it is sent (table `reminders_sent`, as for reminders). A failed send is tried again at
  the next check. An email whose outcome is unknown may be sent twice.
- A test email goes only to the person who asks for it.
- "Today" is the date in the server's time zone (`TZ`).
- Settings are kept apart from company data, so restoring an earlier version of a company does not change them.

## Announcements

Write a title and text, choose every stakeholder, some relationships or chosen people, save the draft and read it
over. Publishing fixes who it is for, shows it on their holder page and, if ticked, emails those with a portal
account. A published announcement cannot be changed; it can be withdrawn from the portal (email already sent stays
sent). "Who it went to" lists each person: sent, failed, opted out, portal only or no portal account. Failed or new
portal accounts are tried for 14 days.

## Statements

On the scheduled day the server works out each portal holder's statement from the records as they stand, stores it
encrypted and emails a note that it is ready. The holder reads it on their page (the latest 12 are kept). Switching
statements on therefore shows holders these figures without a separate "publish" step. Values at the 409A price are
labelled as estimates.

## Scheduled reports

Any ready-made or saved report, daily, weekly or monthly (a day past the end of a month means its last day), to
owners, admins and viewers. Whether each may still see it is checked when it is sent. The email links to
`#/report-run`, which needs sign-in and shows the report as of the run date, worked out from the records as they are
when it is opened. The run log shows every run and each person's result; owners and admins are emailed when a run
does not reach everyone. A monthly schedule is not sent for dates before it was made.

## For developers

- `app/api/_lib/events.js`: `emitEvent(ctx, { kind, companyId, holderId?, subject, data })`. Delivery subscribes in
  `notices/job.js`; `EVENT_MAILS` there says which events send what. Events are written to `notice_records` first.
  `data.expiresOn` puts the date in an offer email.
- `app/api/_lib/notices/`: kinds and texts, what is due, sending once, announcements, statements, schedules, routes.
- Who may be sent a report: `mayViewReport` in `notices/schedules.js`.
- Tests: `app/src/notices.test.js` (also on Postgres with `NOTICES_TEST_DB`, an empty throwaway database that it
  wipes) and `app/src/noticePages.test.js`. They use a fake mailer.
