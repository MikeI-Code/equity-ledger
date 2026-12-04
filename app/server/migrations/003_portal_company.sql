-- Holder portal rows belong to a company. Rows from before accounts existed keep company_id NULL here and
-- are assigned by server/migrate.mjs to PORTAL_DEFAULT_COMPANY_ID or the oldest company (when one exists).
-- Until then the server treats NULL as "the default company" (same rule), so nothing is lost.
ALTER TABLE portal_snapshots ADD COLUMN IF NOT EXISTS company_id text;
ALTER TABLE portal_invites   ADD COLUMN IF NOT EXISTS company_id text;
ALTER TABLE portal_accounts  ADD COLUMN IF NOT EXISTS company_id text;
ALTER TABLE portal_sessions  ADD COLUMN IF NOT EXISTS company_id text;
ALTER TABLE portal_requests  ADD COLUMN IF NOT EXISTS company_id text;
CREATE INDEX IF NOT EXISTS portal_snapshots_company ON portal_snapshots (company_id);
CREATE INDEX IF NOT EXISTS portal_requests_company ON portal_requests (company_id);
CREATE INDEX IF NOT EXISTS portal_accounts_company ON portal_accounts (company_id);
CREATE INDEX IF NOT EXISTS portal_invites_company ON portal_invites (company_id);
