-- What holders see of the cap table, and the beneficiaries they name.
-- Apply with: DATABASE_URL=... node server/migrate.mjs   (idempotent)
--   portal_holder_settings  one row per person an administrator has set a cap table level for; no row means "own"
--   portal_beneficiaries    rec_* is AES-256-GCM (DATA_ENCRYPTION_KEY) over JSON {holderName, beneficiaries[]}, AAD
--                           "company:<company id>|beneficiaries:<holder id>"; entries is how many, nothing about them
-- Neither has a company record: the ledger is not touched.
CREATE TABLE IF NOT EXISTS portal_holder_settings (
  company_id      text NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  holder_id       text NOT NULL,
  cap_table_level text NOT NULL,
  updated_at      timestamptz NOT NULL DEFAULT now(),
  updated_by      text,
  PRIMARY KEY (company_id, holder_id));
CREATE TABLE IF NOT EXISTS portal_beneficiaries (
  company_id     text NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  holder_id      text NOT NULL,
  entries        integer NOT NULL,
  updated_at     timestamptz NOT NULL DEFAULT now(),
  rec_ciphertext bytea NOT NULL,
  rec_iv         bytea NOT NULL,
  rec_tag        bytea NOT NULL,
  rec_key_id     text NOT NULL,
  PRIMARY KEY (company_id, holder_id));
