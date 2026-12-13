-- Additive from v9. Browser upgrade is repeat-safe. No seed data.
CREATE TABLE IF NOT EXISTS broadcasts (
  id TEXT PRIMARY KEY,
  created_by INTEGER NOT NULL,
  message TEXT NOT NULL,
  destinations TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'running',
  max_user_id INTEGER NOT NULL,
  audience INTEGER NOT NULL,
  cursor INTEGER NOT NULL DEFAULT 0,
  queued INTEGER NOT NULL DEFAULT 0,
  skipped INTEGER NOT NULL DEFAULT 0,
  error TEXT,
  owner TEXT,
  until_ms INTEGER NOT NULL DEFAULT 0,
  expires_at INTEGER NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_broadcasts_work ON broadcasts(status,until_ms,updated_at);
ALTER TABLE fallback_jobs ADD COLUMN broadcast_id TEXT;

CREATE INDEX IF NOT EXISTS idx_fallback_broadcast ON fallback_jobs(broadcast_id,status);
