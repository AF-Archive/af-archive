-- Empty development fixture, matching the live table layouts inspected 2026-12-25.
-- Do not execute this fixture against any hosted archive database.
CREATE TABLE IF NOT EXISTS media(
  id TEXT PRIMARY KEY, filename TEXT NOT NULL, r2_key TEXT NOT NULL,
  category TEXT NOT NULL, tags TEXT, description TEXT, uploaded_at INTEGER NOT NULL,
  approved INTEGER DEFAULT 1, title TEXT, creator TEXT, thumb_key TEXT
);
CREATE INDEX IF NOT EXISTS idx_category ON media(category);
CREATE INDEX IF NOT EXISTS idx_uploaded_at ON media(uploaded_at);
CREATE TABLE IF NOT EXISTS limits(
  key TEXT PRIMARY KEY, count INTEGER NOT NULL, expires_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS uploads(
  r2_key TEXT PRIMARY KEY, upload_id TEXT NOT NULL, size INTEGER NOT NULL,
  trusted INTEGER NOT NULL, created_at INTEGER NOT NULL
);
