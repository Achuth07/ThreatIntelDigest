-- Migration: finish moving projects into organizations (WHA-87)
-- Date: 2026-12-23
-- Run once the organizations code is live. Every project has an organization; slugs and the
-- default project are per organization from now on. owner_user_id stays on personal projects as a
-- record of whose they are, but nothing grants access by it.

-- Anything the old code inserted after 027 ran (the trigger already filled these; this is a safety net).
INSERT INTO organizations (name, personal_user_id)
SELECT DISTINCT 'Personal', owner_user_id FROM projects WHERE organization_id IS NULL AND owner_user_id IS NOT NULL
ON CONFLICT (personal_user_id) DO NOTHING;
INSERT INTO memberships (organization_id, user_id, role)
SELECT id, personal_user_id, 'owner' FROM organizations WHERE personal_user_id IS NOT NULL
ON CONFLICT DO NOTHING;
UPDATE projects p SET organization_id = o.id
FROM organizations o WHERE o.personal_user_id = p.owner_user_id AND p.organization_id IS NULL;

ALTER TABLE projects ALTER COLUMN organization_id SET NOT NULL;
ALTER TABLE projects DROP CONSTRAINT IF EXISTS projects_has_owner;
DROP INDEX IF EXISTS idx_projects_user_slug;
DROP INDEX IF EXISTS idx_projects_user_default;

DROP TRIGGER IF EXISTS projects_fill_organization ON projects;
DROP FUNCTION IF EXISTS projects_fill_organization();
