-- Server-side accounts and companies (Postgres). Apply with: DATABASE_URL=... node server/migrate.mjs
-- Secrets are never stored in clear: session, ticket and invite keys are SHA-256 hashes, passwords are scrypt
-- hashes (inside app_users.data), company data is AES-256-GCM ciphertext with the company id as AAD.

CREATE TABLE IF NOT EXISTS app_users (
  id text PRIMARY KEY, email text NOT NULL UNIQUE, data jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now());

CREATE TABLE IF NOT EXISTS app_sessions (       -- key = sha256(session id); 12 h idle / 7 days absolute
  key text PRIMARY KEY, public_id text NOT NULL UNIQUE,
  user_id text NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
  data jsonb NOT NULL, expires_at timestamptz NOT NULL, created_at timestamptz NOT NULL DEFAULT now());
CREATE INDEX IF NOT EXISTS app_sessions_user ON app_sessions (user_id);
CREATE INDEX IF NOT EXISTS app_sessions_expiry ON app_sessions (expires_at);

CREATE TABLE IF NOT EXISTS app_tickets (        -- second sign-in step, 5 minutes
  key text PRIMARY KEY, user_id text NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
  data jsonb NOT NULL, expires_at timestamptz NOT NULL);

CREATE TABLE IF NOT EXISTS companies (
  id text PRIMARY KEY, name text NOT NULL, created_by text,
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now());

CREATE TABLE IF NOT EXISTS memberships (
  user_id text NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
  company_id text NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  role text NOT NULL CHECK (role IN ('owner','admin','viewer')),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, company_id));
CREATE INDEX IF NOT EXISTS memberships_company ON memberships (company_id);

CREATE TABLE IF NOT EXISTS company_data (       -- current version, encrypted
  company_id text PRIMARY KEY REFERENCES companies(id) ON DELETE CASCADE,
  version int NOT NULL, ciphertext bytea NOT NULL, iv bytea NOT NULL, tag bytea NOT NULL, key_id text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(), updated_by text);

CREATE TABLE IF NOT EXISTS company_data_versions (  -- last 20 versions, for restore
  company_id text NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  version int NOT NULL, ciphertext bytea NOT NULL, iv bytea NOT NULL, tag bytea NOT NULL, key_id text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(), updated_by text,
  PRIMARY KEY (company_id, version));

CREATE TABLE IF NOT EXISTS company_invites (    -- key = sha256(token); 7 days, single use
  key text PRIMARY KEY, id text NOT NULL UNIQUE,
  company_id text NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  email text NOT NULL, role text NOT NULL CHECK (role IN ('owner','admin','viewer')),
  data jsonb NOT NULL, expires_at timestamptz NOT NULL, created_at timestamptz NOT NULL DEFAULT now());
CREATE INDEX IF NOT EXISTS company_invites_company ON company_invites (company_id);

CREATE TABLE IF NOT EXISTS audit_log (          -- who did what, when; never company data
  id bigserial PRIMARY KEY, company_id text, user_id text, action text NOT NULL,
  detail jsonb NOT NULL DEFAULT '{}'::jsonb, at timestamptz NOT NULL DEFAULT now());
CREATE INDEX IF NOT EXISTS audit_log_company ON audit_log (company_id, id);
