import { sql, type SQL } from 'drizzle-orm';
import {
  checkAutomationInput, checkDefinition,
  type Automation, type AutomationDefinition, type Execution,
} from '../../shared/automations.js';
import { FOLLOW_PLANS, type FollowPlan } from '../../shared/follows.js';
import { ProjectError } from '../projects.js';

// Reading and changing a project's automations (WHA-95). Callers resolve the project, and check
// access, first: reading needs project:view, changing needs project:manage.

interface Executor { execute(query: SQL): Promise<{ rows: any[] }> }

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HISTORY_LIMIT = 200;

const toAutomation = (row: any): Automation => ({
  id: row.id, name: row.name, enabled: row.enabled, definition: row.definition,
  createdAt: new Date(row.created_at).toISOString(), updatedAt: new Date(row.updated_at).toISOString(),
  lastTriggeredAt: row.last_triggered_at ? new Date(row.last_triggered_at).toISOString() : null,
  executions: Number(row.executions ?? 0),
});

export async function listAutomations(db: Executor, projectId: string): Promise<Automation[]> {
  const { rows } = await db.execute(sql`
    SELECT a.*, (SELECT count(*) FROM automation_executions e WHERE e.automation_id = a.id) AS executions
    FROM automations a WHERE a.project_id = ${projectId}::uuid ORDER BY a.created_at, a.id`);
  return rows.map(toAutomation);
}

/** Every channel a definition names must belong to the project: an automation never reaches into another project. */
async function checkChannels(db: Executor, projectId: string, definition: AutomationDefinition): Promise<void> {
  const ids = definition.actions.map(action => action.channelId);
  const { rows } = await db.execute(sql`SELECT id FROM notification_channels WHERE project_id = ${projectId}::uuid AND id IN (${sql.join(ids.map(id => sql`${id}::uuid`), sql`, `)})`);
  if (rows.length !== ids.length) throw new ProjectError(400, 'Choose a channel that belongs to this project.', 'actions');
}

/** Checks a definition on its own, for the dry-run. */
export async function validateDefinition(db: Executor, projectId: string, input: unknown, plan: FollowPlan): Promise<AutomationDefinition> {
  const checked = checkDefinition(input, FOLLOW_PLANS[plan].automationGroups);
  if (!checked.ok) throw new ProjectError(400, checked.message, checked.field);
  await checkChannels(db, projectId, checked.definition);
  return checked.definition;
}

/** The dry-run only reads, so it needs no real channel (the editor can preview before one exists). */
export function checkPreviewDefinition(input: unknown, plan: FollowPlan): AutomationDefinition {
  const checked = checkDefinition(input, FOLLOW_PLANS[plan].automationGroups);
  if (!checked.ok) throw new ProjectError(400, checked.message, checked.field);
  return checked.definition;
}

export async function createAutomation(db: Executor, userId: number, projectId: string, input: unknown, plan: FollowPlan): Promise<Automation> {
  const checked = checkAutomationInput(input, true, FOLLOW_PLANS[plan].automationGroups);
  if (!checked.ok) throw new ProjectError(400, checked.message, checked.field);
  await checkChannels(db, projectId, checked.definition!);
  const max = FOLLOW_PLANS[plan].automations;
  const { rows: [count] } = await db.execute(sql`SELECT count(*)::int AS n FROM automations WHERE project_id = ${projectId}::uuid`);
  if (count.n >= max) throw new ProjectError(409, `A project can have up to ${max} automations. Delete one to add another.`);
  const { rows: [row] } = await db.execute(sql`
    INSERT INTO automations (project_id, name, enabled, definition, created_by)
    VALUES (${projectId}::uuid, ${checked.name!}, ${checked.enabled ?? true}, ${JSON.stringify(checked.definition)}::jsonb, ${userId}) RETURNING *`);
  return toAutomation(row);
}

export async function updateAutomation(db: Executor, projectId: string, id: string, input: unknown, plan: FollowPlan): Promise<Automation> {
  const current = await getRow(db, projectId, id);
  const checked = checkAutomationInput(input, false, FOLLOW_PLANS[plan].automationGroups);
  if (!checked.ok) throw new ProjectError(400, checked.message, checked.field);
  if (checked.definition) await checkChannels(db, projectId, checked.definition);
  const enabled = checked.enabled ?? current.enabled;
  // Turning it back on starts from now: events from while it was off must not fire it.
  const restarted = enabled && !current.enabled;
  const { rows: [row] } = await db.execute(sql`
    UPDATE automations SET name = ${checked.name ?? current.name}, enabled = ${enabled},
      definition = ${JSON.stringify(checked.definition ?? current.definition)}::jsonb,
      active_since = CASE WHEN ${restarted} THEN now() ELSE active_since END, updated_at = now()
    WHERE id = ${id}::uuid AND project_id = ${projectId}::uuid RETURNING *,
      (SELECT count(*) FROM automation_executions e WHERE e.automation_id = automations.id) AS executions`);
  return toAutomation(row);
}

export async function deleteAutomation(db: Executor, projectId: string, id: string): Promise<void> {
  await getRow(db, projectId, id);
  await db.execute(sql`DELETE FROM automations WHERE id = ${id}::uuid AND project_id = ${projectId}::uuid`);
}

async function getRow(db: Executor, projectId: string, id: string) {
  const { rows } = UUID.test(id)
    ? await db.execute(sql`SELECT * FROM automations WHERE id = ${id}::uuid AND project_id = ${projectId}::uuid`)
    : { rows: [] };
  if (!rows[0]) throw new ProjectError(404, 'No such automation.');
  return rows[0];
}

/** What the project's automations did, newest first, with what each action did. */
export async function listExecutions(db: Executor, projectId: string, automationId?: string): Promise<Execution[]> {
  if (automationId && !UUID.test(automationId)) throw new ProjectError(404, 'No such automation.');
  const { rows } = await db.execute(sql`
    SELECT e.id, e.automation_id, a.name AS automation_name, e.trigger_type, e.cve_id, e.title, e.created_at,
      COALESCE((SELECT jsonb_agg(jsonb_build_object('action', r.action_type, 'status', r.status, 'detail', r.detail) ORDER BY r.created_at, r.id)
                FROM automation_results r WHERE r.execution_id = e.id), '[]'::jsonb) AS results
    FROM automation_executions e JOIN automations a ON a.id = e.automation_id
    WHERE e.project_id = ${projectId}::uuid ${automationId ? sql`AND e.automation_id = ${automationId}::uuid` : sql``}
    ORDER BY e.created_at DESC, e.id LIMIT ${HISTORY_LIMIT}`);
  return rows.map(row => ({
    id: row.id, automationId: row.automation_id, automationName: row.automation_name, trigger: row.trigger_type, cveId: row.cve_id,
    title: row.title, at: new Date(row.created_at).toISOString(), results: row.results,
  }));
}
