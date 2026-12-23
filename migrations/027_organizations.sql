-- Migration: organizations, members, invitations and project members (WHA-87)
-- Date: 2026-12-23
-- Projects move from users into organizations. Every user gets a personal organization the first
-- time they need one (server/organizations.ts); users who already have projects get it here, and
-- their projects move into it. Team organizations are created by users, who invite others by email.
--
-- Roles follow OpenCVE's. In an organization: owner, admin or member. In a project: project_admin,
-- contributor or viewer. Owners and admins act as project admins in every project of their
-- organization; members see only the projects they are added to (project_memberships). The rules
-- live in one place, shared/organizations.ts (can()).
--
-- Two steps, like 024/025: this file is safe with the code from before organizations, which still
-- reads and writes projects by owner_user_id. owner_user_id stays set on personal projects, and a
-- trigger puts a project that old code inserts without an organization into the owner's personal
-- organization. 028_organizations_finalize.sql makes organization_id required once the new code is live.

CREATE TABLE IF NOT EXISTS organizations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
  -- A personal organization has exactly one member, its user. It cannot be deleted, left or shared.
  personal_user_id INTEGER UNIQUE REFERENCES users(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS memberships (
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('owner', 'admin', 'member')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (organization_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_memberships_user ON memberships (user_id);

-- An invitation gives no access until it is accepted, by a signed-in user with the invited address.
-- Only a SHA-256 hash of the emailed token is stored. Owners are made by promotion, not invitation.
CREATE TABLE IF NOT EXISTS invitations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  email TEXT NOT NULL CHECK (email = lower(email) AND length(email) BETWEEN 3 AND 254),
  role TEXT NOT NULL CHECK (role IN ('admin', 'member')),
  token_hash TEXT NOT NULL UNIQUE,
  invited_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  accepted_at TIMESTAMPTZ,
  accepted_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  revoked_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
-- One open invitation per address and organization; inviting again sends a fresh link.
CREATE UNIQUE INDEX IF NOT EXISTS idx_invitations_open ON invitations (organization_id, email) WHERE accepted_at IS NULL AND revoked_at IS NULL;

CREATE TABLE IF NOT EXISTS project_memberships (
  project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('project_admin', 'contributor', 'viewer')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (project_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_project_memberships_user ON project_memberships (user_id);

-- The old rule allowed an owner or an organization, never both; personal projects now have both.
ALTER TABLE projects DROP CONSTRAINT IF EXISTS projects_one_owner;

-- Personal organizations for users who have projects, and their projects moved in.
INSERT INTO organizations (name, personal_user_id)
SELECT DISTINCT 'Personal', owner_user_id FROM projects WHERE owner_user_id IS NOT NULL
ON CONFLICT (personal_user_id) DO NOTHING;
INSERT INTO memberships (organization_id, user_id, role)
SELECT id, personal_user_id, 'owner' FROM organizations WHERE personal_user_id IS NOT NULL
ON CONFLICT DO NOTHING;
UPDATE projects p SET organization_id = o.id
FROM organizations o WHERE o.personal_user_id = p.owner_user_id AND p.organization_id IS NULL;

-- A project now has an organization, and personal projects keep owner_user_id for the old code.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'projects_has_owner') THEN
    ALTER TABLE projects ADD CONSTRAINT projects_has_owner CHECK (organization_id IS NOT NULL OR owner_user_id IS NOT NULL);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'projects_organization_fk') THEN
    ALTER TABLE projects ADD CONSTRAINT projects_organization_fk FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE CASCADE;
  END IF;
  -- API keys can belong to an organization (WHA-42 reserved the column); they share its quota.
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'api_keys_organization_fk') THEN
    ALTER TABLE api_keys ADD CONSTRAINT api_keys_organization_fk FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE CASCADE;
  END IF;
END $$;
CREATE INDEX IF NOT EXISTS idx_api_keys_organization ON api_keys (organization_id) WHERE organization_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_projects_org_default ON projects (organization_id) WHERE is_default;

-- Until 028: a project inserted by the old code goes into its owner's personal organization.
CREATE OR REPLACE FUNCTION projects_fill_organization() RETURNS trigger AS $$
DECLARE org UUID;
BEGIN
  IF NEW.organization_id IS NULL AND NEW.owner_user_id IS NOT NULL THEN
    SELECT id INTO org FROM organizations WHERE personal_user_id = NEW.owner_user_id;
    IF org IS NULL THEN
      INSERT INTO organizations (name, personal_user_id) VALUES ('Personal', NEW.owner_user_id)
      ON CONFLICT (personal_user_id) DO UPDATE SET updated_at = organizations.updated_at
      RETURNING id INTO org;
      INSERT INTO memberships (organization_id, user_id, role) VALUES (org, NEW.owner_user_id, 'owner') ON CONFLICT DO NOTHING;
    END IF;
    NEW.organization_id := org;
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS projects_fill_organization ON projects;
CREATE TRIGGER projects_fill_organization BEFORE INSERT ON projects
  FOR EACH ROW EXECUTE FUNCTION projects_fill_organization();
