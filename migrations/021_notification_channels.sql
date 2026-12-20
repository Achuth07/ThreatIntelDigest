-- Migration: notification channels and their delivery log (WHA-81)
-- Date: 2026-12-19
-- A channel is where alerts go: an email address, a Slack, Teams or Discord incoming webhook, or a
-- generic HTTPS webhook. Everything secret (the URL, custom header values, the webhook signing
-- secret, the email address) is in config_encrypted, AES-256-GCM with NOTIFICATION_ENCRYPTION_KEY
-- (server/notifications/crypto.ts). target_hint is the masked form shown in Settings.
-- Both tables are small: at most 10 channels per user, and deliveries older than 30 days are deleted.

CREATE TABLE IF NOT EXISTS notification_channels (
  id UUID PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  type TEXT NOT NULL CHECK (type IN ('email', 'slack', 'teams', 'discord', 'webhook')),
  name TEXT NOT NULL,
  config_encrypted TEXT NOT NULL,
  target_hint TEXT NOT NULL,
  header_names TEXT[] NOT NULL DEFAULT '{}',
  enabled BOOLEAN NOT NULL DEFAULT true,
  -- Email channels stay unconfirmed, and disabled, until the link in the confirmation email is used.
  confirmed_at TIMESTAMPTZ,
  confirm_token_hash TEXT,
  confirm_expires_at TIMESTAMPTZ,
  last_status TEXT CHECK (last_status IN ('ok', 'failed')),
  last_status_at TIMESTAMPTZ,
  last_error TEXT,
  -- Deliveries in a row that failed after every retry. At 3 the channel is disabled and the owner told.
  consecutive_failures INTEGER NOT NULL DEFAULT 0,
  disabled_reason TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_notification_channels_user ON notification_channels (user_id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_notification_channels_confirm_token ON notification_channels (confirm_token_hash) WHERE confirm_token_hash IS NOT NULL;

-- One row per message sent to a channel. message holds the content only while a retry is pending.
CREATE TABLE IF NOT EXISTS notification_deliveries (
  id UUID PRIMARY KEY,
  channel_id UUID NOT NULL REFERENCES notification_channels(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('test', 'alert')),
  title TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending', 'delivered', 'retrying', 'failed')),
  attempts INTEGER NOT NULL DEFAULT 0,
  response_status INTEGER,
  error TEXT,
  message JSONB,
  next_attempt_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  completed_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_notification_deliveries_user ON notification_deliveries (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_notification_deliveries_due ON notification_deliveries (next_attempt_at) WHERE status = 'retrying';
