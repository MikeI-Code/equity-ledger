-- A company's Word templates (Documents > Word templates): the .docx files, one row per version. Names, purposes and
-- fields are in the company record. Apply with: DATABASE_URL=... node server/migrate.mjs   (idempotent)
-- One AES-256-GCM ciphertext per row (DATA_ENCRYPTION_KEY), AAD "company:<company id>|wordtpl:<id>:file". Rows are
-- never updated: a new version is a new row. The size limit (5 MB) is enforced by the API.

CREATE TABLE IF NOT EXISTS company_word_files (
  company_id      text NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  id              text NOT NULL,
  size            integer NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  file_ciphertext bytea NOT NULL,
  file_iv         bytea NOT NULL,
  file_tag        bytea NOT NULL,
  file_key_id     text NOT NULL,
  PRIMARY KEY (company_id, id));
