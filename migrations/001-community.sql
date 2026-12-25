-- Additive. Rehearse against an isolated copy first.
CREATE TABLE IF NOT EXISTS hearts(
  media_id TEXT NOT NULL REFERENCES media(id) ON DELETE CASCADE,
  voter TEXT NOT NULL, created_at INTEGER NOT NULL,
  PRIMARY KEY(media_id,voter)
);
CREATE TABLE IF NOT EXISTS comments(
  id TEXT PRIMARY KEY, media_id TEXT NOT NULL REFERENCES media(id) ON DELETE CASCADE,
  author_key TEXT NOT NULL, parent TEXT, body TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS comments_thread ON comments(media_id,created_at);
CREATE TABLE IF NOT EXISTS sources(
  id TEXT PRIMARY KEY, url TEXT NOT NULL UNIQUE, title TEXT NOT NULL,
  notes TEXT NOT NULL, approved INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS sources_review ON sources(approved,created_at);
CREATE INDEX IF NOT EXISTS archive_thumb_key ON media(thumb_key);
CREATE INDEX IF NOT EXISTS archive_media_key ON media(r2_key);
CREATE INDEX IF NOT EXISTS archive_catalog ON media(approved,uploaded_at DESC,id DESC);
CREATE TABLE IF NOT EXISTS contributor_keys(
  id TEXT PRIMARY KEY, label TEXT NOT NULL, digest TEXT NOT NULL UNIQUE,
  created_at INTEGER NOT NULL, revoked_at INTEGER
);
CREATE TABLE IF NOT EXISTS multipart_contributors(
  r2_key TEXT PRIMARY KEY, contributor_id TEXT NOT NULL, created_at INTEGER NOT NULL
);

-- Deletion and recording the keys are a single database operation.
-- R2 cleanup can then be retried independently after a transient failure.
CREATE TABLE IF NOT EXISTS archive_cleanup (
  object_key TEXT PRIMARY KEY, queued_at INTEGER NOT NULL
);
CREATE TRIGGER IF NOT EXISTS archive_enqueue_deleted AFTER DELETE ON media
BEGIN
  INSERT OR IGNORE INTO archive_cleanup(object_key,queued_at)
    SELECT OLD.r2_key, unixepoch() WHERE length(OLD.r2_key)>0;
  INSERT OR IGNORE INTO archive_cleanup(object_key,queued_at)
    SELECT OLD.thumb_key, unixepoch() WHERE length(OLD.thumb_key)>0;
END;
