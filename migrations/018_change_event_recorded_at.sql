-- Migration: When each change event was stored, for cursor-based sync (WHA-67)
-- Date: 2026-12-13
-- created_at is when a change happened at the source (NVD, EPSS). The sync often stores events
-- hours later, so paging by created_at would skip events that arrive behind a client's cursor.
-- /v1/changes pages by recorded_at instead. now() is evaluated once here, so Postgres keeps it as
-- a default for existing rows without rewriting the table; new rows get their insert time.

ALTER TABLE cve_change_events ADD COLUMN IF NOT EXISTS recorded_at TIMESTAMPTZ NOT NULL DEFAULT now();
CREATE INDEX IF NOT EXISTS idx_cve_change_events_recorded ON cve_change_events (recorded_at, id);
