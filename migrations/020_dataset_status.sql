-- Migration: dataset freshness for GET /v1/status (WHA-65)
-- Date: 2026-12-14
-- Each sync job writes its dataset's row when it runs: last_synced_at on success, last_error on
-- failure. GET /v1/status reads this table, so a client can tell "no new data" (recent sync, same
-- data) from "the feed stopped" (no recent sync). News is not listed: its freshness comes from the
-- newest article, since many feeds write it all day.

CREATE TABLE IF NOT EXISTS dataset_status (
  dataset TEXT PRIMARY KEY,
  last_synced_at TIMESTAMPTZ,
  last_attempt_at TIMESTAMPTZ,
  last_error TEXT,
  record_count BIGINT,
  source_updated_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
