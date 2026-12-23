-- Migration: projects, second step (WHA-83)
-- Date: 2026-12-22
-- Run once the code that sets project_id is live (024_projects.sql explains the two steps).
-- Makes project_id required, drops the per-user unique index so one target can be followed in
-- several projects, and removes the trigger that filled in project_id for the old code.

-- Rows the old code inserted after 024 already have a project (the trigger); this catches any other.
UPDATE subscriptions s SET project_id = p.id FROM projects p
WHERE s.project_id IS NULL AND p.owner_user_id = s.user_id AND p.is_default;
UPDATE notification_channels c SET project_id = p.id FROM projects p
WHERE c.project_id IS NULL AND p.owner_user_id = c.user_id AND p.is_default;

ALTER TABLE subscriptions ALTER COLUMN project_id SET NOT NULL;
ALTER TABLE notification_channels ALTER COLUMN project_id SET NOT NULL;
DROP INDEX IF EXISTS idx_subscriptions_user_target;

DROP TRIGGER IF EXISTS subscriptions_fill_project ON subscriptions;
DROP TRIGGER IF EXISTS notification_channels_fill_project ON notification_channels;
DROP FUNCTION IF EXISTS projects_fill_default();
