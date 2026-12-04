-- Uploaded documents (Documents > Import a document): the original PDF or image, plus a record of what was read from it.
-- Apply with: DATABASE_URL=... node server/migrate.mjs   (idempotent)
-- Two AES-256-GCM ciphertexts per row (DATA_ENCRYPTION_KEY), neither inside the company JSON:
--   file_*  the original bytes, AAD "company:<company id>|doc:<id>:file"
--   rec_*   JSON {filename, type, uploadedAt, uploadedBy, sha256, extracted text, applied fields and their snippets, ...},
--           AAD "company:<company id>|doc:<id>:record"
-- A row copied onto another company or document id will not decrypt. The size limit (25 MB) is enforced by the API.

CREATE TABLE IF NOT EXISTS company_documents (
  id              text PRIMARY KEY,
  company_id      text NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  size            integer NOT NULL,
  mime            text NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  file_ciphertext bytea,
  file_iv         bytea,
  file_tag        bytea,
  file_key_id     text,
  rec_ciphertext  bytea,
  rec_iv          bytea,
  rec_tag         bytea,
  rec_key_id      text);
CREATE INDEX IF NOT EXISTS company_documents_company ON company_documents (company_id, created_at);
