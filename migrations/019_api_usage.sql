-- Migration: API usage per key, and suspensions (WHA-47)
-- Date: 2026-12-13
-- One row per day, key, route group and status group ('2xx', '3xx', '4xx', '429' or '5xx'). Each request adds 1 to its row with an
-- upsert, so the table grows by rows per active key per day, not per request. Rows older than
-- 13 months are deleted by the API's occasional cleanup. No paths, query strings or bodies are kept.

CREATE TABLE IF NOT EXISTS api_usage_daily (
  day DATE NOT NULL,
  key_id TEXT NOT NULL,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  route_group TEXT NOT NULL,
  status_group TEXT NOT NULL,
  requests INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day, key_id, route_group, status_group)
);
CREATE INDEX IF NOT EXISTS idx_api_usage_daily_user_day ON api_usage_daily (user_id, day);

-- A suspended key is refused like a revoked one, but an admin can lift the suspension.
ALTER TABLE api_keys ADD COLUMN IF NOT EXISTS suspended_at TIMESTAMPTZ;

-- Suspending a user stops every key they own without touching the keys themselves.
CREATE TABLE IF NOT EXISTS api_user_suspensions (
  user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  reason TEXT,
  suspended_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
