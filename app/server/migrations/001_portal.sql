-- Holder portal storage (Postgres). Apply with: DATABASE_URL=... node server/migrate.mjs
-- Every table is (key, holder_id, data jsonb, expires_at) so the store stays one small interface.
-- Secrets are never stored in clear: invite and session keys are SHA-256 hashes, passwords are scrypt hashes.

CREATE TABLE IF NOT EXISTS portal_snapshots (   -- one row per holder: only that holder's data
  key text PRIMARY KEY, holder_id text NOT NULL, data jsonb NOT NULL,
  expires_at timestamptz, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS portal_invites (     -- key = sha256(token)
  key text PRIMARY KEY, holder_id text NOT NULL, data jsonb NOT NULL,
  expires_at timestamptz, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS portal_accounts (    -- key = lower-case email
  key text PRIMARY KEY, holder_id text NOT NULL, data jsonb NOT NULL,
  expires_at timestamptz, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS portal_sessions (    -- key = sha256(session id)
  key text PRIMARY KEY, holder_id text NOT NULL, data jsonb NOT NULL,
  expires_at timestamptz, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS portal_requests (    -- exercise requests
  key text PRIMARY KEY, holder_id text NOT NULL, data jsonb NOT NULL,
  expires_at timestamptz, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now());

CREATE INDEX IF NOT EXISTS portal_snapshots_holder ON portal_snapshots (holder_id);
CREATE INDEX IF NOT EXISTS portal_invites_holder ON portal_invites (holder_id);
CREATE INDEX IF NOT EXISTS portal_accounts_holder ON portal_accounts (holder_id);
CREATE INDEX IF NOT EXISTS portal_sessions_holder ON portal_sessions (holder_id);
CREATE INDEX IF NOT EXISTS portal_sessions_expiry ON portal_sessions (expires_at);
CREATE INDEX IF NOT EXISTS portal_requests_holder ON portal_requests (holder_id);
