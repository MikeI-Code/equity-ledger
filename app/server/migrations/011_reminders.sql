-- Which reminder emails have gone out, so that one already sent is not repeated after a restart (api/_lib/reminders.js).
-- Apply with: DATABASE_URL=... node server/migrate.mjs   (idempotent)
-- A row is claimed (claimed_at) before sending and marked (sent_at) once sent. A failed send deletes it; one left unsent
-- is claimed again after 10 minutes. recipient '' stands for the whole reminder, otherwise it is one person's user id.
-- Holds ids, stages and dates only: no names, addresses or company data.
CREATE TABLE IF NOT EXISTS reminders_sent (
  company_id text NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  kind       text NOT NULL,
  subject    text NOT NULL,
  stage      text NOT NULL,
  recipient  text NOT NULL,
  claimed_at timestamptz NOT NULL,
  sent_at    timestamptz,
  PRIMARY KEY (company_id, kind, subject, stage, recipient));
