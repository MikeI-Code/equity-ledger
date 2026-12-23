-- Tender offer elections made in the holder portal. Apply with: DATABASE_URL=... node server/migrate.mjs (idempotent)
-- One row per holder and offer, keyed te_<company>_<offer>_<holder>. The offer itself is part of the company data.

CREATE TABLE IF NOT EXISTS portal_elections (
  key text PRIMARY KEY, holder_id text NOT NULL, data jsonb NOT NULL,
  expires_at timestamptz, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  company_id text);
CREATE INDEX IF NOT EXISTS portal_elections_company ON portal_elections (company_id);
CREATE INDEX IF NOT EXISTS portal_elections_holder ON portal_elections (holder_id);
