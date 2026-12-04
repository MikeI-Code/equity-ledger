-- Document package share links (Packages > Share link). Server mode only.
-- Apply with: DATABASE_URL=... node server/migrate.mjs   (idempotent)
-- A share is one recipient's link to one built package (a zip). The link carries a random token; only the SHA-256 of the
-- token is stored, so a database copy cannot be turned back into a working link. The zip and a small description of it
-- (package name, company name, file list) are AES-256-GCM ciphertexts (DATA_ENCRYPTION_KEY) with the company id and share
-- id as associated data. They are decrypted only to answer a request that carries a valid, unexpired, unrevoked token.
-- Revoking a share deletes the stored zip. Access rows hold no document content.

CREATE TABLE IF NOT EXISTS package_shares (
  id              text PRIMARY KEY,
  company_id      text NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  package_id      text NOT NULL,                 -- the package record in the company data (not a foreign key: it lives in the encrypted JSON)
  token_hash      text NOT NULL UNIQUE,          -- hex SHA-256 of the token; the token itself is never stored
  recipient_name  text NOT NULL DEFAULT '',
  recipient_email text NOT NULL DEFAULT '',
  created_by      text,                          -- app_users.id
  created_at      timestamptz NOT NULL DEFAULT now(),
  expires_at      timestamptz NOT NULL,
  revoked_at      timestamptz,
  revoked_by      text,
  size            integer,
  zip_sha256      text,
  zip_ciphertext  bytea,
  zip_iv          bytea,
  zip_tag         bytea,
  zip_key_id      text,
  meta_ciphertext bytea,
  meta_iv         bytea,
  meta_tag        bytea,
  meta_key_id     text);
CREATE INDEX IF NOT EXISTS package_shares_company ON package_shares (company_id, created_at DESC);
CREATE INDEX IF NOT EXISTS package_shares_package ON package_shares (company_id, package_id);

CREATE TABLE IF NOT EXISTS package_share_access (
  id         bigserial PRIMARY KEY,
  share_id   text NOT NULL REFERENCES package_shares(id) ON DELETE CASCADE,
  company_id text NOT NULL,
  at         timestamptz NOT NULL DEFAULT now(),
  action     text NOT NULL CHECK (action IN ('view','download')),
  ip         text NOT NULL DEFAULT '',
  user_agent text NOT NULL DEFAULT '');
CREATE INDEX IF NOT EXISTS package_share_access_share ON package_share_access (share_id, at DESC);
