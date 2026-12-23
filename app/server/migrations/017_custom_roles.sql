-- Custom roles. Apply with: DATABASE_URL=... node server/migrate.mjs (idempotent). Run it before starting the new
-- server: the membership queries read role_id.
-- A role definition (name, permissions, departments, cost centres) is AES-256-GCM ciphertext like the company data,
-- with "company:<id>|role:<role id>" as AAD: department names are company data.

CREATE TABLE IF NOT EXISTS company_roles (
  company_id   text NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  id           text NOT NULL,
  ciphertext   bytea NOT NULL,
  iv           bytea NOT NULL,
  tag          bytea NOT NULL,
  key_id       text NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, id));

ALTER TABLE memberships ADD COLUMN IF NOT EXISTS role_id text;

-- the role checks of 002_accounts.sql, widened; dropped and added again so that this file can be run twice
ALTER TABLE memberships DROP CONSTRAINT IF EXISTS memberships_role_check;
ALTER TABLE memberships ADD CONSTRAINT memberships_role_check CHECK (role IN ('owner','admin','viewer','custom'));
ALTER TABLE company_invites DROP CONSTRAINT IF EXISTS company_invites_role_check;
ALTER TABLE company_invites ADD CONSTRAINT company_invites_role_check
  CHECK (role IN ('owner','admin','viewer','custom'));
