-- Signed envelopes imported from another SignuDoc instance (Documents > Import signed envelopes). Server mode only.
-- Apply with: DATABASE_URL=... node server/migrate.mjs   (idempotent)
-- One row per envelope: the signed PDF and the certificate of completion exactly as received, plus a record (provenance,
-- verification result, signers, text). Three AES-256-GCM ciphertexts (DATA_ENCRYPTION_KEY), none of them inside the company JSON:
--   signed_*  the signed PDF bytes,       AAD "company:<company id>|signed-import:<id>:signed"
--   cert_*    the certificate PDF bytes,  AAD "...|signed-import:<id>:certificate"
--   rec_*     JSON record,                AAD "...|signed-import:<id>:record"
-- A row copied onto another company or id will not decrypt. Originals are never rewritten: a file can be stored once.
-- status: 'uploading' (files arriving, purged after a day), 'pending' (waiting in a pending import for an owner or admin), 'filed'.
-- source_key is SHA-256 of "<source origin>|env:<envelope id>" (or the file hash when the envelope id is unknown), so no readable
-- address or id sits in a plain column. The two unique indexes are what make re-importing the same envelope (same source and
-- id, or the same signed file) a skip, even when two imports run at once. NULLs do not collide, so uploading rows are free.

CREATE TABLE IF NOT EXISTS signed_imports (
  id                text PRIMARY KEY,
  company_id        text NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  status            text NOT NULL DEFAULT 'uploading' CHECK (status IN ('uploading','pending','filed')),
  source_key        text,
  sha256            text,
  size              integer,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  filed_at          timestamptz,
  signed_ciphertext bytea,
  signed_iv         bytea,
  signed_tag        bytea,
  signed_key_id     text,
  cert_ciphertext   bytea,
  cert_iv           bytea,
  cert_tag          bytea,
  cert_key_id       text,
  rec_ciphertext    bytea,
  rec_iv            bytea,
  rec_tag           bytea,
  rec_key_id        text);
CREATE UNIQUE INDEX IF NOT EXISTS signed_imports_source ON signed_imports (company_id, source_key);
CREATE UNIQUE INDEX IF NOT EXISTS signed_imports_sha ON signed_imports (company_id, sha256);
CREATE INDEX IF NOT EXISTS signed_imports_company ON signed_imports (company_id, created_at);
