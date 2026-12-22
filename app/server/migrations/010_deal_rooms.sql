-- Deal rooms: folders of documents an owner or admin shares with invited people through the holder portal.
-- Apply with: DATABASE_URL=... node server/migrate.mjs   (idempotent)
-- One table for the four kinds of row, because they are only ever read by company and room:
--   room    a room. rec {name, folders}. status active | closed
--   file    a copy of a document (never a pointer to company_documents). rec {filename, folder, sha256, by, documentId}
--   member  someone who may open the room. person_id is their portal account id. rec {name, email}
--   event   one opened file. person_id opened it. rec {name, email, fileId, filename}
-- Taking a file out or ending access sets status 'removed' (the file's bytes are emptied), so the history stays readable.
-- file_* and rec_* are AES-256-GCM ciphertexts (DATA_ENCRYPTION_KEY), AAD "company:<company id>|room:<id>:file|record".
CREATE TABLE IF NOT EXISTS deal_room_items (
  id              text PRIMARY KEY,
  company_id      text NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  room_id         text NOT NULL,
  kind            text NOT NULL,
  person_id       text,
  status          text NOT NULL,
  size            integer NOT NULL DEFAULT 0,
  mime            text,
  created_at      timestamptz NOT NULL DEFAULT now(),
  ended_at        timestamptz,
  file_ciphertext bytea,
  file_iv         bytea,
  file_tag        bytea,
  file_key_id     text,
  rec_ciphertext  bytea NOT NULL,
  rec_iv          bytea NOT NULL,
  rec_tag         bytea NOT NULL,
  rec_key_id      text NOT NULL);
CREATE INDEX IF NOT EXISTS deal_room_items_room ON deal_room_items (company_id, room_id, kind, created_at);
CREATE INDEX IF NOT EXISTS deal_room_items_person ON deal_room_items (company_id, person_id) WHERE kind = 'member';
CREATE UNIQUE INDEX IF NOT EXISTS deal_room_items_member ON deal_room_items (company_id, room_id, person_id) WHERE kind = 'member' AND status = 'active';
