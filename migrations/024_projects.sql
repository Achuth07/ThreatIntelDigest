-- Migration: projects (WHA-83)
-- Date: 2026-12-22
-- A project groups follows (subscriptions) and notification channels, so one account can watch
-- several clients, teams or environments with separate feeds and alerts.
--
-- Ownership: a project belongs to a user today. organization_id is there for WHA-87, which moves
-- projects into organizations; exactly one owner is set (the CHECK below). Slugs are unique per owner.
--
-- Every user who already follows something or has a channel gets a "Default" project, and their
-- rows move into it. Other users get theirs the first time they open a project (server/projects.ts).
--
-- Two steps, so the site keeps working while it deploys: this file is safe with the code from before
-- projects (a trigger puts rows it inserts without a project into the default project), and
-- 025_projects_finalize.sql makes project_id required and drops the old unique index once the new
-- code is live.

CREATE TABLE IF NOT EXISTS projects (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
  organization_id UUID,
  name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 60),
  slug TEXT NOT NULL CHECK (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$' AND length(slug) <= 60),
  description TEXT NOT NULL DEFAULT '' CHECK (length(description) <= 500),
  active BOOLEAN NOT NULL DEFAULT true,
  -- The project used when a request names none. One per user; it cannot be deleted.
  is_default BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT projects_one_owner CHECK ((owner_user_id IS NULL) <> (organization_id IS NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_projects_user_slug ON projects (owner_user_id, slug) WHERE owner_user_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_projects_org_slug ON projects (organization_id, slug) WHERE organization_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_projects_user_default ON projects (owner_user_id) WHERE is_default;

INSERT INTO projects (owner_user_id, name, slug, is_default)
SELECT user_id, 'Default', 'default', true
FROM (SELECT user_id FROM subscriptions UNION SELECT user_id FROM notification_channels) owners
ON CONFLICT DO NOTHING;

-- Follows: one row per project and target. user_id stays as the person who added it. The old
-- per-user unique index stays until 025, because the code from before projects names it.
ALTER TABLE subscriptions ADD COLUMN IF NOT EXISTS project_id UUID REFERENCES projects(id) ON DELETE CASCADE;
UPDATE subscriptions s SET project_id = p.id FROM projects p
WHERE s.project_id IS NULL AND p.owner_user_id = s.user_id AND p.is_default;
CREATE UNIQUE INDEX IF NOT EXISTS idx_subscriptions_project_target ON subscriptions (project_id, target_type, target_id);
CREATE INDEX IF NOT EXISTS idx_subscriptions_user ON subscriptions (user_id);

-- Channels: each belongs to one project. Deleting a project deletes its channels.
ALTER TABLE notification_channels ADD COLUMN IF NOT EXISTS project_id UUID REFERENCES projects(id) ON DELETE CASCADE;
UPDATE notification_channels c SET project_id = p.id FROM projects p
WHERE c.project_id IS NULL AND p.owner_user_id = c.user_id AND p.is_default;
CREATE INDEX IF NOT EXISTS idx_notification_channels_project ON notification_channels (project_id);

-- Until 025: rows inserted without a project (by the code from before projects) go to the owner's
-- default project, created if needed.
CREATE OR REPLACE FUNCTION projects_fill_default() RETURNS trigger AS $$
BEGIN
  IF NEW.project_id IS NULL THEN
    INSERT INTO projects (owner_user_id, name, slug, is_default) VALUES (NEW.user_id, 'Default', 'default', true)
    ON CONFLICT DO NOTHING;
    SELECT id INTO NEW.project_id FROM projects WHERE owner_user_id = NEW.user_id AND is_default;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS subscriptions_fill_project ON subscriptions;
CREATE TRIGGER subscriptions_fill_project BEFORE INSERT ON subscriptions FOR EACH ROW EXECUTE FUNCTION projects_fill_default();
DROP TRIGGER IF EXISTS notification_channels_fill_project ON notification_channels;
CREATE TRIGGER notification_channels_fill_project BEFORE INSERT ON notification_channels FOR EACH ROW EXECUTE FUNCTION projects_fill_default();
