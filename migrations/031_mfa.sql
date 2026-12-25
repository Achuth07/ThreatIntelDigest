-- Migration: multi-factor authentication for email and password sign-in (WHA-86)
-- Date: 2026-12-24
-- A new table only, so it is safe to run before the code that uses it is live, and to rerun.
-- Run it first: signing in with a password reads this table and fails without it.

CREATE TABLE IF NOT EXISTS user_mfa (
  user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  -- The authenticator app's secret, encrypted (server/notifications/crypto.ts). Never logged.
  secret_encrypted TEXT NOT NULL,
  -- NULL while setup is waiting for the first code. Only a set value makes sign-in ask for one.
  enabled_at TIMESTAMPTZ,
  -- The 30-second step of the last accepted code, so that no code works twice.
  last_used_step BIGINT,
  -- Keyed hashes of the recovery codes not used yet. A code is removed when it is used.
  recovery_hashes TEXT[] NOT NULL DEFAULT '{}',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
