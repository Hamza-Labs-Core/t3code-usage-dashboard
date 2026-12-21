-- D1 schema for self-hosted T3 Code Usage Dashboard on Cloudflare Workers.

CREATE TABLE IF NOT EXISTS owner_config (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  user_agent TEXT
);
CREATE INDEX IF NOT EXISTS sessions_expires_idx ON sessions(expires_at);

CREATE TABLE IF NOT EXISTS api_tokens (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  scope TEXT NOT NULL CHECK (scope IN ('sync', 'limits:read', 'usage:read')),
  token_hash TEXT NOT NULL UNIQUE,
  token_prefix TEXT NOT NULL,
  created_at TEXT NOT NULL,
  last_used_at TEXT,
  revoked_at TEXT
);
CREATE INDEX IF NOT EXISTS api_tokens_hash_idx ON api_tokens(token_hash);

CREATE TABLE IF NOT EXISTS machines (
  id TEXT PRIMARY KEY,
  label TEXT NOT NULL,
  platform TEXT,
  last_sync_at TEXT NOT NULL,
  last_limits_at TEXT,
  last_usage_at TEXT
);

CREATE TABLE IF NOT EXISTS snapshots (
  machine_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('limits', 'usage:1', 'usage:7', 'usage:30', 'usage:90')),
  payload_json TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (machine_id, kind),
  FOREIGN KEY (machine_id) REFERENCES machines(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS renewal_overrides (
  account_id TEXT PRIMARY KEY,
  date TEXT NOT NULL,
  cadence TEXT NOT NULL CHECK (cadence IN ('monthly', 'quarterly', 'annual', 'none')),
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS login_attempts (
  ip_hash TEXT PRIMARY KEY,
  window_start_ms INTEGER NOT NULL,
  count INTEGER NOT NULL
);
