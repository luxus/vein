CREATE TABLE IF NOT EXISTS push_subscriptions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  token_id TEXT NOT NULL,
  endpoint TEXT NOT NULL UNIQUE,
  p256dh TEXT NOT NULL,
  auth TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_push_subs_user_id ON push_subscriptions (user_id);

CREATE TABLE IF NOT EXISTS sold_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT NOT NULL,
  league TEXT NOT NULL,
  tab_name TEXT NOT NULL,
  item_name TEXT NOT NULL,
  chaos_value REAL NOT NULL DEFAULT 0,
  exalted_value REAL NOT NULL DEFAULT 0,
  divine_value REAL NOT NULL DEFAULT 0,
  detected_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_sold_events_user_ts ON sold_events (user_id, detected_at DESC);
