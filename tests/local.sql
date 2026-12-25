-- Empty development fixture only. Never run against the hosted archive.
CREATE TABLE IF NOT EXISTS media(
  id TEXT PRIMARY KEY, filename TEXT NOT NULL, r2_key TEXT UNIQUE NOT NULL,
  category TEXT, tags TEXT, description TEXT, title TEXT, creator TEXT,
  uploaded_at INTEGER, approved INTEGER NOT NULL DEFAULT 0, thumb_key TEXT
);
CREATE INDEX IF NOT EXISTS local_thumb ON media(thumb_key);
CREATE INDEX IF NOT EXISTS local_feed ON media(approved,uploaded_at DESC,id DESC);
