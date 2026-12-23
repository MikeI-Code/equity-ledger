-- Notices (api/_lib/notices): per company email settings, holder choices, queued events, announcements, report
-- schedules and their runs, statements and the send log. Apply with: DATABASE_URL=... node server/migrate.mjs
-- One row per record; `type` says which. Announcement text and statements are encrypted inside `data`.
-- What has been sent is claimed in reminders_sent (011), not here.
CREATE TABLE IF NOT EXISTS notice_records (
  company_id text NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  type       text NOT NULL,
  id         text NOT NULL,
  data       jsonb NOT NULL,
  PRIMARY KEY (company_id, type, id));
