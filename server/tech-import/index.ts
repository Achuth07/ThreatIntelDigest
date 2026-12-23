import { sql, type SQL } from 'drizzle-orm';
import { FOLLOW_PLANS } from '../../shared/follows.js';
import { targetKey, type ImportPreview, type ImportResult, type ImportTarget } from '../../shared/tech-import.js';
import { FollowError, listFollows, planFor } from '../follows.js';
import { resolveProject } from '../projects.js';
import { matchComponents } from './match.js';
import { ImportError, decodeUpload, parseImport } from './parse.js';

// Importing vendors and products to follow from a file (WHA-89). previewImport() reads the file and
// returns matches to review, saving nothing; applyImport() then saves the ones the user chose.
// A project's follows are shared by everyone in it (WHA-87): both need the contributor role, and
// "replace" works on the whole project. Plan limits count the follows each person added, as
// addFollow() does, so importing into a shared project uses the importer's own allowance.

interface Executor { execute(query: SQL): Promise<{ rows: any[] }> }
interface Database extends Executor { transaction<T>(work: (tx: any) => Promise<T>): Promise<T> }

/** Vendors and products the user can have in this project, after what they follow elsewhere. */
async function slotsFor(db: Executor, userId: number, projectId: string): Promise<number> {
  const { rows: [other] } = await db.execute(sql`
    SELECT count(*)::int AS total, count(*) FILTER (WHERE target_type IN ('vendor', 'product'))::int AS technology
    FROM subscriptions WHERE user_id = ${userId}
      AND NOT (project_id = ${projectId}::uuid AND target_type IN ('vendor', 'product'))`);
  const plan = FOLLOW_PLANS[planFor(userId)];
  return Math.max(0, Math.min(plan.technology - other.technology, plan.total - other.total));
}

export async function previewImport(db: Executor, userId: number, projectId: string, file: unknown): Promise<ImportPreview> {
  await resolveProject(db as any, userId, projectId, 'project:edit');
  let parsed;
  try {
    parsed = parseImport(decodeUpload(file));
  } catch (error) {
    if (error instanceof ImportError) throw new FollowError(400, error.message);
    throw error;
  }
  const result = await matchComponents(db, parsed.components);
  const follows = await listFollows(db, projectId);
  return {
    format: parsed.format, components: parsed.components.length, ...result,
    current: follows.filter(f => f.type === 'vendor' || f.type === 'product')
      .map(f => ({ type: f.type as 'vendor' | 'product', id: Number(f.target), label: f.label })),
    slots: await slotsFor(db, userId, projectId),
  };
}

function checkTargets(value: unknown): ImportTarget[] {
  if (!Array.isArray(value) || !value.length) throw new FollowError(400, 'Choose at least one vendor or product.');
  if (value.length > 1000) throw new FollowError(400, 'Too many vendors and products in one import.');
  const targets = new Map<string, ImportTarget>();
  for (const item of value) {
    if ((item?.type !== 'vendor' && item?.type !== 'product') || !Number.isInteger(item.id) || item.id < 1 || item.id > 2_147_483_647) {
      throw new FollowError(400, 'Each target needs a type (vendor or product) and a catalog id.');
    }
    targets.set(targetKey(item), { type: item.type, id: item.id });
  }
  return [...targets.values()];
}

/**
 * Saves the reviewed targets. "add" keeps what the project follows; "replace" also unfollows its
 * vendors and products that are not in the list. Actors, KEV, topics and industries always stay,
 * and so does a follow that is in both, with the date it started.
 */
export async function applyImport(database: Database, userId: number, projectId: string, input: { mode?: unknown; targets?: unknown }): Promise<ImportResult> {
  if (input.mode !== 'add' && input.mode !== 'replace') throw new FollowError(400, 'mode must be add or replace.');
  const targets = checkTargets(input.targets);
  await resolveProject(database as any, userId, projectId, 'project:edit');
  return database.transaction(async (db: Executor) => {
    // One import at a time per user, so two cannot pass the limit together.
    await db.execute(sql`SELECT 1 FROM users WHERE id = ${userId} FOR UPDATE`);
    const wanted = sql`jsonb_to_recordset(${JSON.stringify(targets)}::jsonb) AS w(type text, id int)`;
    const { rows: [{ n: known }] } = await db.execute(sql`
      SELECT count(*)::int AS n FROM ${wanted}
      WHERE (w.type = 'vendor' AND EXISTS (SELECT 1 FROM vendors v WHERE v.id = w.id)) OR (w.type = 'product' AND EXISTS (SELECT 1 FROM products p WHERE p.id = w.id))`);
    if (known !== targets.length) throw new FollowError(404, 'Some of these vendors or products are no longer in the catalog. Import the file again.');

    let removed = 0;
    if (input.mode === 'replace') {
      const { rows } = await db.execute(sql`
        DELETE FROM subscriptions s WHERE s.project_id = ${projectId}::uuid AND s.target_type IN ('vendor', 'product')
          AND NOT EXISTS (SELECT 1 FROM ${wanted} WHERE w.type = s.target_type AND w.id::text = s.target_id) RETURNING s.id`);
      removed = rows.length;
    }
    const { rows: added } = await db.execute(sql`
      INSERT INTO subscriptions (user_id, project_id, target_type, target_id)
      SELECT ${userId}, ${projectId}::uuid, w.type, w.id::text FROM ${wanted}
      ON CONFLICT (project_id, target_type, target_id) DO NOTHING RETURNING id`);
    const { rows: [{ n: total }] } = await db.execute(sql`
      SELECT count(*)::int AS n FROM subscriptions WHERE project_id = ${projectId}::uuid AND target_type IN ('vendor', 'product')`);
    // The importer's own vendors and products here, against what their plan leaves for this project.
    const { rows: [{ n: mine }] } = await db.execute(sql`
      SELECT count(*)::int AS n FROM subscriptions WHERE project_id = ${projectId}::uuid AND user_id = ${userId} AND target_type IN ('vendor', 'product')`);
    const slots = await slotsFor(db, userId, projectId);
    // Throwing rolls everything back, the removals included. Unfollowing alone is always allowed.
    if (added.length && mine > slots) throw new FollowError(409, `You can add up to ${slots} vendors and products to this project on your plan; this would make ${mine}. Choose fewer.`);
    return { added: added.length, removed, total };
  });
}
