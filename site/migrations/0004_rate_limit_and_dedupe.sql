-- Atomic dedupe/in-flight lock for anonymous GitHub item reports
CREATE TABLE IF NOT EXISTS report_dedupe (
  dedupe_hash TEXT PRIMARY KEY,
  status TEXT NOT NULL,
  issue_number INTEGER,
  issue_url TEXT,
  expires_at INTEGER NOT NULL
);

-- Short-lived single-use mobile PWA pairing codes (exchanged for dedicated device API tokens)
CREATE TABLE IF NOT EXISTS mobile_pair_codes (
  code_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  label TEXT NOT NULL DEFAULT 'mobile',
  limit_per_min INTEGER NOT NULL DEFAULT 6,
  limit_per_day INTEGER NOT NULL DEFAULT 150,
  expires_at INTEGER NOT NULL,
  consumed_at INTEGER
);
