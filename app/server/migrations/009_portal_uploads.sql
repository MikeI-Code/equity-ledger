-- Files sent in through the holder portal by stakeholders and invited outside contributors, waiting for review.
-- Apply with: DATABASE_URL=... node server/migrate.mjs   (idempotent)
-- Two AES-256-GCM ciphertexts per row (DATA_ENCRYPTION_KEY), like company_documents:
--   file_*  the original bytes, AAD "company:<company id>|upload:<id>:file"; emptied once accepted, declined or withdrawn
--   rec_*   JSON {filename, note, by, email, sha256, decisionNote, ...}, AAD "company:<company id>|upload:<id>:record"
-- person_id is the portal account's id (a stakeholder id, or gst_... for a contributor). Nothing here is a company
-- record: accepting copies the file into company_documents.
CREATE TABLE IF NOT EXISTS portal_uploads (
  id              text PRIMARY KEY,
  company_id      text NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  person_id       text NOT NULL,
  status          text NOT NULL,
  size            integer NOT NULL,
  mime            text NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  decided_at      timestamptz,
  file_ciphertext bytea,
  file_iv         bytea,
  file_tag        bytea,
  file_key_id     text,
  rec_ciphertext  bytea NOT NULL,
  rec_iv          bytea NOT NULL,
  rec_tag         bytea NOT NULL,
  rec_key_id      text NOT NULL);
CREATE INDEX IF NOT EXISTS portal_uploads_company ON portal_uploads (company_id, person_id, created_at);
