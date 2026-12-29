-- Multi-user API tokens (multiple labels per user_id, e.g. linux, windows, mobile)
CREATE TABLE IF NOT EXISTS api_tokens (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  label TEXT NOT NULL DEFAULT '',
  token_hash TEXT NOT NULL UNIQUE,
  limit_per_min INTEGER NOT NULL DEFAULT 6,
  limit_per_day INTEGER NOT NULL DEFAULT 150,
  revoked_at INTEGER,
  last_used_at INTEGER,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_api_tokens_user_id ON api_tokens (user_id);

-- Global per-user quota windows shared across all tokens belonging to the same user_id
CREATE TABLE IF NOT EXISTS api_usage_windows (
  bucket_key TEXT PRIMARY KEY,
  count INTEGER NOT NULL,
  reset_at INTEGER NOT NULL
);
