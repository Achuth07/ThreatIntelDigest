-- Migration: the alert engine (WHA-82)
-- Date: 2026-12-22
-- alert_state holds one watermark: everything recorded up to then has been matched. It moves in the
-- same transaction that queues the messages, so a run that dies half way is simply repeated.
-- alert_sent is the "never twice" record. Its key is the channel and the event, which is stricter
-- than channel, event and subscription: an event matched by two follows is still sent once.

CREATE TABLE IF NOT EXISTS alert_state (
  id SMALLINT PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  watermark TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS alert_sent (
  channel_id UUID NOT NULL REFERENCES notification_channels(id) ON DELETE CASCADE,
  -- change:<cve_change_events.id>, kev:<CVE> or article:<articles.id>
  event_key TEXT NOT NULL,
  delivery_id UUID NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (channel_id, event_key)
);
CREATE INDEX IF NOT EXISTS idx_alert_sent_created ON alert_sent (created_at);

-- Each user's filters for CVEs in followed technology. No row means the defaults in shared/alerts.ts.
CREATE TABLE IF NOT EXISTS alert_settings (
  user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  min_cvss NUMERIC(3,1) CHECK (min_cvss BETWEEN 0 AND 10),
  min_epss NUMERIC(6,5) CHECK (min_epss BETWEEN 0 AND 1),
  kev_only BOOLEAN NOT NULL DEFAULT false,
  change_types TEXT[] NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- The channel behind the "Watchlist Alerts" switch (user_preferences.email_watchlist_alerts).
ALTER TABLE notification_channels ADD COLUMN IF NOT EXISTS is_account_email BOOLEAN NOT NULL DEFAULT false;
CREATE UNIQUE INDEX IF NOT EXISTS idx_notification_channels_account_email ON notification_channels (user_id) WHERE is_account_email;
