-- Signing (SignuDoc) envelopes per company, plus the signed PDF and certificate kept as encrypted copies.
-- Apply with: DATABASE_URL=... node server/migrate.mjs   (idempotent)
-- Files are AES-256-GCM ciphertext (DATA_ENCRYPTION_KEY) with the company id (and envelope id and kind) as AAD,
-- so a row copied onto another company will not decrypt. Rows are written when an envelope is created through
-- /api/sign and kept current by the SignuDoc webhook and by reads that refresh from upstream.

CREATE TABLE IF NOT EXISTS sign_envelopes (
  envelope_id   text PRIMARY KEY,                 -- SignuDoc envelope id
  company_id    text NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  doc_ref       text,                             -- the app's own reference to the document (set by the client, per company)
  title         text,
  status        text NOT NULL DEFAULT 'sent',     -- draft | sent | completed | declined | voided | expired
  signers       jsonb NOT NULL DEFAULT '[]',      -- [{id, ref, name, email, role, step, status, viewedAt, signedAt, declinedAt}]
  created_by    text,                             -- app_users.id (null when recovered from a webhook)
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  completed_at  timestamptz,
  last_event_at timestamptz);
CREATE INDEX IF NOT EXISTS sign_envelopes_company ON sign_envelopes (company_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS sign_envelopes_docref ON sign_envelopes (company_id, doc_ref);

CREATE TABLE IF NOT EXISTS sign_files (
  envelope_id   text NOT NULL REFERENCES sign_envelopes(envelope_id) ON DELETE CASCADE,
  kind          text NOT NULL CHECK (kind IN ('signed','certificate')),
  company_id    text NOT NULL,
  ciphertext    bytea NOT NULL,
  iv            bytea NOT NULL,
  tag           bytea NOT NULL,
  key_id        text NOT NULL,
  size          integer NOT NULL,
  content_type  text NOT NULL DEFAULT 'application/pdf',
  created_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (envelope_id, kind));
