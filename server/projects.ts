import { sql, type SQL } from 'drizzle-orm';
import { FOLLOW_PLANS, TECH_TYPES } from '../shared/follows.js';
import { checkProjectInput, slugify, type Project, type ProjectOverview } from '../shared/projects.js';
import { techMatcher, listFollows, planFor } from './follows.js';

// Projects (WHA-83): each groups follows and notification channels, with its own feed. Projects
// belong to a user; WHA-87 moves them into organizations through projects.organization_id. Like
// follows, only signed-in users reach this module.

interface Executor { execute(query: SQL): Promise<{ rows: any[] }> }

export class ProjectError extends Error {
  constructor(public status: 400 | 404 | 409, message: string, public field?: string) { super(message); }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const COLUMNS = sql`id, name, slug, description, active, is_default, created_at`;

function toProject(row: any): Project {
  return {
    id: row.id, name: row.name, slug: row.slug, description: row.description, active: row.active,
    isDefault: row.is_default, createdAt: new Date(row.created_at).toISOString(),
  };
}

/** The user's default project, created the first time it is needed. */
export async function ensureDefaultProject(db: Executor, userId: number): Promise<Project> {
  const read = async () => (await db.execute(sql`
    SELECT ${COLUMNS} FROM projects WHERE owner_user_id = ${userId} AND is_default`)).rows[0];
  const existing = await read();
  if (existing) return toProject(existing);
  // The slug "default" is reserved for this project (createProject never hands it out).
  await db.execute(sql`
    INSERT INTO projects (owner_user_id, name, slug, is_default) VALUES (${userId}, 'Default', 'default', true)
    ON CONFLICT DO NOTHING`);
  return toProject(await read());
}

export async function listProjects(db: Executor, userId: number): Promise<Project[]> {
  await ensureDefaultProject(db, userId);
  const { rows } = await db.execute(sql`
    SELECT ${COLUMNS} FROM projects WHERE owner_user_id = ${userId} ORDER BY is_default DESC, created_at, id`);
  return rows.map(toProject);
}

/** The project a request names, or the default project when it names none. Only the owner's projects. */
export async function resolveProject(db: Executor, userId: number, projectId: unknown): Promise<Project> {
  if (projectId === undefined || projectId === null || projectId === '') return ensureDefaultProject(db, userId);
  if (typeof projectId !== 'string' || !UUID.test(projectId)) throw new ProjectError(400, 'project must be a project id.', 'project');
  const { rows } = await db.execute(sql`SELECT ${COLUMNS} FROM projects WHERE id = ${projectId}::uuid AND owner_user_id = ${userId}`);
  if (!rows.length) throw new ProjectError(404, 'No such project.');
  return toProject(rows[0]);
}

async function freeSlug(db: Executor, userId: number, name: string): Promise<string> {
  const base = slugify(name);
  const { rows } = await db.execute(sql`
    SELECT slug FROM projects WHERE owner_user_id = ${userId} AND (slug = ${base} OR slug LIKE ${`${base}-%`})`);
  const taken = new Set<string>(rows.map(r => r.slug));
  taken.add('default');
  if (!taken.has(base)) return base;
  for (let n = 2; ; n++) if (!taken.has(`${base}-${n}`)) return `${base}-${n}`;
}

export async function createProject(db: Executor, userId: number, input: { name?: unknown; description?: unknown }): Promise<Project> {
  const checked = checkProjectInput(input, true);
  if (!checked.ok) throw new ProjectError(400, checked.message, checked.field);
  await ensureDefaultProject(db, userId);
  const limit = FOLLOW_PLANS[planFor(userId)].projects;
  const { rows: [{ n }] } = await db.execute(sql`SELECT count(*)::int AS n FROM projects WHERE owner_user_id = ${userId}`);
  if (n >= limit) throw new ProjectError(409, `You can have up to ${limit} projects on your plan. Delete one first.`);
  const slug = await freeSlug(db, userId, checked.name!);
  const { rows } = await db.execute(sql`
    INSERT INTO projects (owner_user_id, name, slug, description) VALUES (${userId}, ${checked.name!}, ${slug}, ${checked.description ?? ''})
    RETURNING ${COLUMNS}`);
  return toProject(rows[0]);
}

export async function updateProject(db: Executor, userId: number, projectId: unknown, input: { name?: unknown; description?: unknown; active?: unknown }): Promise<Project> {
  const project = await resolveProject(db, userId, typeof projectId === 'string' && projectId ? projectId : 'missing');
  const checked = checkProjectInput(input, false);
  if (!checked.ok) throw new ProjectError(400, checked.message, checked.field);
  if (project.isDefault && checked.active === false) throw new ProjectError(409, 'The default project cannot be paused.', 'active');
  const { rows } = await db.execute(sql`
    UPDATE projects SET
      name = ${checked.name ?? project.name},
      description = ${checked.description ?? project.description},
      active = ${checked.active ?? project.active},
      updated_at = now()
    WHERE id = ${project.id}::uuid AND owner_user_id = ${userId}
    RETURNING ${COLUMNS}`);
  return toProject(rows[0]);
}

/** Deletes a project with its follows and channels. The default project stays. */
export async function deleteProject(db: Executor, userId: number, projectId: unknown): Promise<void> {
  const project = await resolveProject(db, userId, typeof projectId === 'string' && projectId ? projectId : 'missing');
  if (project.isDefault) throw new ProjectError(409, 'The default project cannot be deleted.');
  await db.execute(sql`DELETE FROM projects WHERE id = ${project.id}::uuid AND owner_user_id = ${userId}`);
}

/** Counts for a project's overview: what it follows, and the CVEs affecting its technology. */
export async function projectOverview(db: Executor, userId: number, project: Project): Promise<ProjectOverview> {
  const follows = await listFollows(db, userId, project.id);
  const tech = techMatcher(follows.filter(f => f.type === 'product'), follows.filter(f => f.type === 'vendor'));
  const { rows: [channels] } = await db.execute(sql`SELECT count(*)::int AS n FROM notification_channels WHERE project_id = ${project.id}::uuid`);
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
