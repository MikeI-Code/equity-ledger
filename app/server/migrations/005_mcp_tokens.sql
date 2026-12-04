-- AI assistant access (MCP): personal access tokens and pending imports. Apply with: DATABASE_URL=... node server/migrate.mjs (idempotent)
-- A token is shown once; only its SHA-256 is stored (key). Each token belongs to one company and one member, with a
-- scope cap ('read' or 'draft') that is also checked against the member's current role on every call.
-- Pending imports are drafts staged by an assistant. The payload is AES-256-GCM ciphertext (DATA_ENCRYPTION_KEY) with
-- the company id and import id as AAD; nothing here changes the cap table until a person accepts it in the app.

CREATE TABLE IF NOT EXISTS mcp_tokens (
  key          text PRIMARY KEY,                 -- sha256(token)
  id           text NOT NULL UNIQUE,             -- public id, used to list and revoke
  company_id   text NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  user_id      text NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
  data         jsonb NOT NULL,                   -- {name, scope, hint, lastUsedAt, revokedAt, ...}; never the token itself
  expires_at   timestamptz,                      -- null = no expiry
  created_at   timestamptz NOT NULL DEFAULT now());
CREATE INDEX IF NOT EXISTS mcp_tokens_company ON mcp_tokens (company_id, created_at);
CREATE INDEX IF NOT EXISTS mcp_tokens_user ON mcp_tokens (user_id);

CREATE TABLE IF NOT EXISTS mcp_pending_imports (
  id           text PRIMARY KEY,
  company_id   text NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  data         jsonb NOT NULL,                   -- metadata only: {kind, target, createdBy, tokenId, tokenName, counts}
  ciphertext   bytea NOT NULL,
  iv           bytea NOT NULL,
  tag          bytea NOT NULL,
  key_id       text NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now());
CREATE INDEX IF NOT EXISTS mcp_pending_company ON mcp_pending_imports (company_id, created_at);
