-- Migration: subscriptions, what each user follows (WHA-80)
-- Date: 2026-12-20
-- One row per thing followed. WHA-80 uses the types actor (target = threat_groups.slug),
-- kev (target = 'all' or 'ransomware'), topic and industry (target = a name from shared/follows.ts).
-- WHA-79 will add vendor and product follows to the same table, so the check already allows them.
-- user_id is the owner; WHA-83 may later add a project column next to it.
-- Creates one new, empty table, so it locks nothing in use.

CREATE TABLE IF NOT EXISTS subscriptions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  target_type TEXT NOT NULL CHECK (target_type IN ('actor', 'kev', 'topic', 'industry', 'vendor', 'product')),
  target_id TEXT NOT NULL CHECK (length(target_id) BETWEEN 1 AND 200),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_subscriptions_user_target ON subscriptions (user_id, target_type, target_id);
-- For the alert engine (WHA-82): who follows this actor, product or KEV option.
CREATE INDEX IF NOT EXISTS idx_subscriptions_target ON subscriptions (target_type, target_id);
