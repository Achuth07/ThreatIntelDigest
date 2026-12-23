import { sql, type SQL } from 'drizzle-orm';
import { FOLLOW_PLANS, TECH_TYPES } from '../shared/follows.js';
import { PROJECT_ROLES, can, effectiveProjectRole, type Action, type ProjectRole } from '../shared/organizations.js';
import { checkProjectInput, slugify, type Project, type ProjectMember, type ProjectOverview } from '../shared/projects.js';
import { techMatcher, listFollows, planFor } from './follows.js';
import { ensurePersonalOrg, pruneAccess, requireOrg } from './organizations.js';

// Projects (WHA-83): each groups follows and notification channels, with its own feed. Projects
// belong to organizations (WHA-87): owners and admins see all of an organization's projects, members
// only those they are added to (project_memberships). Every function here resolves the project with
// the access it needs (can() in shared/organizations.ts). Only signed-in users reach this module.

interface Executor { execute(query: SQL): Promise<{ rows: any[] }> }

export class ProjectError extends Error {
  constructor(public status: 400 | 403 | 404 | 409, message: string, public field?: string) { super(message); }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// The projects a user can see, with their role in each.
const visible = (userId: number) => sql`
  SELECT p.id, p.name, p.slug, p.description, p.active, p.is_default, p.created_at, p.organization_id,
         o.name AS organization_name, o.personal_user_id IS NOT NULL AS personal, m.role AS org_role, pm.role AS assigned_role
  FROM projects p
  JOIN organizations o ON o.id = p.organization_id
  JOIN memberships m ON m.organization_id = p.organization_id AND m.user_id = ${userId}
  LEFT JOIN project_memberships pm ON pm.project_id = p.id AND pm.user_id = ${userId}
  WHERE (m.role IN ('owner', 'admin') OR pm.role IS NOT NULL)`;

function toProject(row: any): Project {
  return {
    id: row.id, name: row.name, slug: row.slug, description: row.description, active: row.active,
    isDefault: row.is_default, createdAt: new Date(row.created_at).toISOString(),
    organizationId: row.organization_id, organizationName: row.organization_name, personal: row.personal,
    role: effectiveProjectRole(row.org_role, row.assigned_role)!,
    orgRole: row.org_role,
  };
}

/** The user's default project, in their personal organization, created the first time it is needed. */
export async function ensureDefaultProject(db: Executor, userId: number): Promise<Project> {
  const orgId = await ensurePersonalOrg(db, userId);
  const read = async () => (await db.execute(sql`${visible(userId)} AND p.organization_id = ${orgId}::uuid AND p.is_default`)).rows[0];
  const existing = await read();
  if (existing) return toProject(existing);
  // The slug "default" is reserved for this project (createProject never hands it out).
  await db.execute(sql`
    INSERT INTO projects (owner_user_id, organization_id, name, slug, is_default) VALUES (${userId}, ${orgId}::uuid, 'Default', 'default', true)
    ON CONFLICT DO NOTHING`);
  return toProject(await read());
}

/** Every project the user can see: their personal organization's first, then each team organization's. */
export async function listProjects(db: Executor, userId: number): Promise<Project[]> {
  await ensureDefaultProject(db, userId);
  const { rows } = await db.execute(sql`${visible(userId)}
    ORDER BY (o.personal_user_id IS NOT NULL) DESC, o.created_at, o.id, p.is_default DESC, p.created_at, p.id`);
  return rows.map(toProject);
}

/**
 * The project a request names, or the default project when it names none, if the user may take the
 * action in it. A project they cannot see is 404, so ids reveal nothing; one they can see but not
 * change is 403.
 */
export async function resolveProject(db: Executor, userId: number, projectId: unknown, action: Action = 'project:view'): Promise<Project> {
  let row: any;
  if (projectId === undefined || projectId === null || projectId === '') {
    const project = await ensureDefaultProject(db, userId);
    row = (await db.execute(sql`${visible(userId)} AND p.id = ${project.id}::uuid`)).rows[0];
  } else {
    if (typeof projectId !== 'string' || !UUID.test(projectId)) throw new ProjectError(400, 'project must be a project id.', 'project');
    row = (await db.execute(sql`${visible(userId)} AND p.id = ${projectId}::uuid`)).rows[0];
  }
  if (!row) throw new ProjectError(404, 'No such project.');
  if (!can({ org: row.org_role, project: row.assigned_role, personal: row.personal }, action)) {
    throw new ProjectError(403, action === 'project:edit'
      ? 'You can view this project but not change what it follows. Ask a project admin for the contributor role.'
      : 'Your role in this project does not allow that.');
  }
  return toProject(row);
}

async function freeSlug(db: Executor, orgId: string, name: string): Promise<string> {
  const base = slugify(name);
  const { rows } = await db.execute(sql`
    SELECT slug FROM projects WHERE organization_id = ${orgId}::uuid AND (slug = ${base} OR slug LIKE ${`${base}-%`})`);
  const taken = new Set<string>(rows.map(r => r.slug));
  taken.add('default');
  if (!taken.has(base)) return base;
  for (let n = 2; ; n++) if (!taken.has(`${base}-${n}`)) return `${base}-${n}`;
}

/** Creates a project in an organization (the personal one unless `organization` names another). */
export async function createProject(db: Executor, userId: number, input: { name?: unknown; description?: unknown; organization?: unknown }): Promise<Project> {
  const checked = checkProjectInput(input, true);
  if (!checked.ok) throw new ProjectError(400, checked.message, checked.field);
  const personal = input.organization === undefined || input.organization === null || input.organization === '';
  const orgId = personal ? (await ensureDefaultProject(db, userId)).organizationId : input.organization;
  const org = await requireOrg(db, userId, orgId, 'org:create_project');
  const limit = FOLLOW_PLANS[planFor(userId)].projects;
  const { rows: [{ n }] } = await db.execute(sql`SELECT count(*)::int AS n FROM projects WHERE organization_id = ${org.id}::uuid`);
  if (n >= limit) throw new ProjectError(409, `An organization can have up to ${limit} projects on your plan. Delete one first.`);
  const slug = await freeSlug(db, org.id, checked.name!);
  // owner_user_id stays set on personal projects only (migrations/027_organizations.sql).
  const { rows: [{ id }] } = await db.execute(sql`
    INSERT INTO projects (owner_user_id, organization_id, name, slug, description)
    VALUES (${org.personal ? userId : null}, ${org.id}::uuid, ${checked.name!}, ${slug}, ${checked.description ?? ''})
    RETURNING id`);
  return resolveProject(db, userId, id);
}

export async function updateProject(db: Executor, userId: number, projectId: unknown, input: { name?: unknown; description?: unknown; active?: unknown }): Promise<Project> {
  const project = await resolveProject(db, userId, typeof projectId === 'string' && projectId ? projectId : 'missing', 'project:manage');
  const checked = checkProjectInput(input, false);
  if (!checked.ok) throw new ProjectError(400, checked.message, checked.field);
  if (project.isDefault && checked.active === false) throw new ProjectError(409, 'The default project cannot be paused.', 'active');
  await db.execute(sql`
    UPDATE projects SET
      name = ${checked.name ?? project.name},
      description = ${checked.description ?? project.description},
      active = ${checked.active ?? project.active},
      updated_at = now()
    WHERE id = ${project.id}::uuid`);
  return resolveProject(db, userId, project.id);
}

/** Deletes a project with its follows and channels. The default project stays. */
export async function deleteProject(db: Executor, userId: number, projectId: unknown): Promise<void> {
  const project = await resolveProject(db, userId, typeof projectId === 'string' && projectId ? projectId : 'missing', 'project:delete');
  if (project.isDefault) throw new ProjectError(409, 'The default project cannot be deleted.');
  await db.execute(sql`DELETE FROM projects WHERE id = ${project.id}::uuid`);
}

/** Counts for a project's overview: what it follows, the user's own channels, and the CVEs affecting its technology. */
export async function projectOverview(db: Executor, userId: number, project: Project): Promise<ProjectOverview> {
  const follows = await listFollows(db, project.id);
  const tech = techMatcher(follows.filter(f => f.type === 'product'), follows.filter(f => f.type === 'vendor'));
  const { rows: [channels] } = await db.execute(sql`
    SELECT count(*)::int AS n FROM notification_channels WHERE project_id = ${project.id}::uuid AND user_id = ${userId}`);
  const overview: ProjectOverview = {
    follows: follows.length,
    technology: follows.filter(f => (TECH_TYPES as readonly string[]).includes(f.type)).length,
    channels: channels.n,
    newThisWeek: 0, critical30d: 0, kev: 0,
  };
  if (!tech.any) return overview;
  const { rows: [counts] } = await db.execute(sql`
    SELECT count(*) FILTER (WHERE v.published_date >= now() - interval '7 days')::int AS new_this_week,
           count(*) FILTER (WHERE v.published_date >= now() - interval '30 days' AND v.cvss_v3_severity = 'CRITICAL')::int AS critical_30d,
           count(k.cve_id)::int AS kev
    FROM vulnerabilities v LEFT JOIN known_exploited_vulnerabilities k ON k.cve_id = v.id
    WHERE v.id IN (${tech.cveIds})`);
  return { ...overview, newThisWeek: counts.new_this_week, critical30d: counts.critical_30d, kev: counts.kev };
}

// ---- Who works in a project (WHA-87) ----

/**
 * Everyone in the project: owners and admins (through their organization role) and members added
 * to it. Project admins also see the organization's other members, to add them.
 */
export async function listProjectMembers(db: Executor, userId: number, projectId: unknown): Promise<ProjectMember[]> {
  const project = await resolveProject(db, userId, projectId);
  const manager = project.role === 'project_admin';
  const { rows } = await db.execute(sql`
    SELECT m.user_id, m.role AS org_role, pm.role AS assigned_role, u.name, u.email
    FROM memberships m JOIN users u ON u.id = m.user_id
    LEFT JOIN project_memberships pm ON pm.project_id = ${project.id}::uuid AND pm.user_id = m.user_id
    WHERE m.organization_id = ${project.organizationId}::uuid
    ORDER BY array_position(ARRAY['owner', 'admin', 'member'], m.role), lower(u.name), m.user_id`);
  return rows
    .map(r => ({
      userId: r.user_id, name: r.name, email: r.email, orgRole: r.org_role,
      role: effectiveProjectRole(r.org_role, r.assigned_role), inherited: r.org_role !== 'member',
    }))
    .filter(m => manager || m.role !== null);
}

/** Adds an organization member to the project, or changes their role there. */
export async function setProjectMember(db: Executor, actorId: number, projectId: unknown, targetId: number, role: unknown): Promise<void> {
  const project = await resolveProject(db, actorId, projectId, 'project:manage');
  if (typeof role !== 'string' || !(PROJECT_ROLES as readonly string[]).includes(role)) {
    throw new ProjectError(400, 'role must be project_admin, contributor or viewer.', 'role');
  }
  const { rows } = await db.execute(sql`SELECT role FROM memberships WHERE organization_id = ${project.organizationId}::uuid AND user_id = ${targetId}`);
  if (!rows[0]) throw new ProjectError(404, 'Only members of the organization can be added. Invite them first.');
  if (rows[0].role !== 'member') throw new ProjectError(409, 'Owners and admins already manage every project in the organization.');
  await db.execute(sql`
    INSERT INTO project_memberships (project_id, user_id, role) VALUES (${project.id}::uuid, ${targetId}, ${role as ProjectRole})
    ON CONFLICT (project_id, user_id) DO UPDATE SET role = EXCLUDED.role`);
}

/** Takes a member out of the project; their alert channels in it go too. */
export async function removeProjectMember(db: Executor, actorId: number, projectId: unknown, targetId: number): Promise<void> {
  const project = await resolveProject(db, actorId, projectId, 'project:manage');
  const { rows } = await db.execute(sql`DELETE FROM project_memberships WHERE project_id = ${project.id}::uuid AND user_id = ${targetId} RETURNING user_id`);
  if (!rows.length) throw new ProjectError(404, 'That person is not added to this project.');
  await pruneAccess(db, project.organizationId, targetId);
}
