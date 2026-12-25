import { sql, type SQL } from 'drizzle-orm';
import type { Follow } from '../shared/follows.js';
import { effectiveProjectRole } from '../shared/organizations.js';
import type { Project } from '../shared/projects.js';
import {
  CLOSED_STATUSES, TRACKER_AGES, TRACKER_BULK_MAX, TRACKER_NOTE_MAX, TRACKER_PAGE_SIZE, TRACKER_VIEWS, isClosed, isTrackerStatus,
  type TrackedCve, type TrackerChange, type TrackerDetail, type TrackerFlag, type TrackerList, type TrackerPerson, type TrackerStatus, type TrackerUpdate, type TrackerView,
} from '../shared/tracker.js';
import { listFollows, techMatcher } from './follows.js';
import { ProjectError } from './projects.js';
import { descriptionOf } from './reports/content.js';

// The CVE tracker (WHA-88): a project's status, assignee and note for each CVE, with history. Callers
// resolve the project first with the access needed (resolveProject). Only signed-in users get here.

interface Executor { execute(query: SQL): Promise<{ rows: any[] }> }
interface Database extends Executor { transaction<T>(work: (tx: any) => Promise<T>): Promise<T> }

const CVE_ID = /^CVE-\d{4}-\d{4,12}$/;
const list = (values: readonly unknown[]) => sql.join(values.map(value => sql`${value}`), sql`, `);

const CLOSED = sql`(t.status IN (${list(CLOSED_STATUSES)}))`;
// The same score the alerts use: NVD's CVSS 3, else CISA's or the vendor's, else CVSS 4, else CVSS 2.
const SCORE = sql`coalesce(v.cvss_v3_score::numeric, sc.cvss3_score, sc.cvss4_score, v.cvss_v2_score::numeric)`;
// "Not applicable" is about the product, which neither KEV nor a higher score changes. A CVE closed
// before it had any score only needs another look if it turns out to be high.
const CAN_FLAG = sql`(${CLOSED} AND t.status <> 'not_applicable')`;
const KEV_FLAG = sql`(${CAN_FLAG} AND k.cve_id IS NOT NULL AND NOT coalesce(t.seen_kev, false))`;
const SCORE_FLAG = sql`(${CAN_FLAG} AND coalesce(${SCORE} > coalesce(t.seen_score, 6.9), false))`;
const FLAGGED = sql`(${KEV_FLAG} OR ${SCORE_FLAG})`;
const OVERDUE = sql`(k.due_date < current_date AND NOT coalesce(${CLOSED}, false))`;

/** Joins everything shown about a CVE to `base`, which has its id and tracker row (t). */
const facts = (id: SQL) => sql`
  LEFT JOIN vulnerabilities v ON v.id = ${id}
  LEFT JOIN cve_scores sc ON sc.cve_id = ${id}
  LEFT JOIN cve_products cp ON cp.cve_id = ${id}
  LEFT JOIN known_exploited_vulnerabilities k ON k.cve_id = ${id}`;

const COLUMNS = sql`
  t.status, t.note, t.assignee_id, t.updated_at, u.name AS assignee_name, ${KEV_FLAG} AS kev_flag, ${SCORE_FLAG} AS score_flag,
  ${SCORE} AS score, v.epss_score, v.published_date, v.vendors, cp.product_ids, left(v.search_vector, 1500) AS text,
  k.cve_id IS NOT NULL AS is_kev, k.vulnerability_name, k.known_ransomware_campaign_use = 'Known' AS ransomware,
  to_char(k.due_date, 'YYYY-MM-DD') AS due_date, ${OVERDUE} AS overdue`;

type Matcher = ReturnType<typeof techMatcher>;
const matcher = (follows: Follow[]) => techMatcher(follows.filter(f => f.type === 'product'), follows.filter(f => f.type === 'vendor'));

function toCve(row: any, tech: Matcher): TrackedCve {
  const flags: TrackerFlag[] = [...(row.kev_flag ? ['kev' as const] : []), ...(row.score_flag ? ['score' as const] : [])];
  return {
    cveId: row.id, status: row.status ?? null, note: row.note ?? '', flags,
    assignee: row.assignee_id ? { userId: row.assignee_id, name: row.assignee_name } : null,
    updatedAt: row.updated_at ? new Date(row.updated_at).toISOString() : null,
    name: row.vulnerability_name ?? null, description: descriptionOf(row.id, row.text),
    cvss: row.score == null ? null : Number(row.score), epss: row.epss_score == null ? null : Number(row.epss_score),
    publishedAt: row.published_date ? new Date(row.published_date).toISOString() : null,
    kev: row.is_kev === true, ransomware: row.ransomware === true, dueDate: row.due_date ?? null, overdue: row.overdue === true,
    matched: tech.reasons(row.product_ids, row.vendors),
  };
}

/** Everyone who can see the project, and so can be assigned a CVE in it. */
export async function projectPeople(db: Executor, project: Project): Promise<TrackerPerson[]> {
  const { rows } = await db.execute(sql`
    SELECT m.user_id, m.role, pm.role AS assigned_role, u.name
    FROM memberships m JOIN users u ON u.id = m.user_id
    LEFT JOIN project_memberships pm ON pm.project_id = ${project.id}::uuid AND pm.user_id = m.user_id
    WHERE m.organization_id = ${project.organizationId}::uuid ORDER BY lower(u.name), m.user_id`);
  return rows.filter(r => effectiveProjectRole(r.role, r.assigned_role)).map(r => ({ userId: r.user_id, name: r.name }));
}

const one = (value: unknown) => (Array.isArray(value) ? value[0] : value);
const bad = (message: string, field: string) => new ProjectError(400, message, field);

/** Reads the filters in a query string. Unknown values are refused rather than ignored. */
function readFilters(query: Record<string, unknown>, userId: number) {
  const view = (one(query.view) ?? 'open') as TrackerView;
  if (!Object.hasOwn(TRACKER_VIEWS, view)) throw bad(`view must be one of: ${Object.keys(TRACKER_VIEWS).join(', ')}.`, 'view');
  const status = one(query.status) || undefined;
  if (status !== undefined && !isTrackerStatus(status)) throw bad('Unknown status.', 'status');
  const who = one(query.assignee) || undefined;
  const assignee = who === 'me' ? userId : who === 'none' ? null : who === undefined ? undefined : Number(who);
  if (typeof assignee === 'number' && !(Number.isInteger(assignee) && assignee > 0 && assignee < 2 ** 31)) throw bad('assignee must be me, none or a user id.', 'assignee');
  const minCvss = one(query.min_cvss) ? Number(one(query.min_cvss)) : undefined;
  if (minCvss !== undefined && !(minCvss >= 0 && minCvss <= 10)) throw bad('min_cvss must be 0 to 10.', 'min_cvss');
  const days = one(query.days) ? Number(one(query.days)) : 90;
  if (!(TRACKER_AGES as readonly number[]).includes(days)) throw bad(`days must be one of: ${TRACKER_AGES.join(', ')}.`, 'days');
  const page = one(query.page) ? Number(one(query.page)) : 1;
  if (!Number.isInteger(page) || page < 1 || page > 1000) throw bad('page must be 1 to 1000.', 'page');
  return {
    view, status, assignee, minCvss, days, page,
    kev: one(query.kev) === '1', overdue: one(query.overdue) === '1', flagged: one(query.flagged) === '1',
    q: String(one(query.q) ?? '').trim().slice(0, 100),
  };
}

export async function listTracked(db: Executor, userId: number, project: Project, query: Record<string, unknown>): Promise<TrackerList> {
  const f = readFilters(query, userId);
  const tech = matcher(await listFollows(db, project.id));

  const where: SQL[] = [];
  if (f.view === 'open') where.push(sql`(NOT ${CLOSED} OR ${FLAGGED})`);
  if (f.view === 'closed') where.push(CLOSED);
  if (f.view === 'triage') {
    if (f.days) where.push(sql`(v.published_date >= now() - make_interval(days => ${f.days}) OR k.date_added >= current_date - ${f.days}::int)`);
  } else {
    if (f.status) where.push(sql`t.status = ${f.status}`);
    if (f.assignee === null) where.push(sql`t.assignee_id IS NULL`);
    else if (f.assignee !== undefined) where.push(sql`t.assignee_id = ${f.assignee}`);
    if (f.flagged) where.push(FLAGGED);
  }
  if (f.minCvss !== undefined) where.push(sql`${SCORE} >= ${f.minCvss}`);
  if (f.kev) where.push(sql`k.cve_id IS NOT NULL`);
  if (f.overdue) where.push(OVERDUE);
  if (f.q) {
    const like = `%${f.q.replace(/[\\%_]/g, '\\$&')}%`;
    where.push(sql`(b.id ILIKE ${like} OR k.vulnerability_name ILIKE ${like} OR t.note ILIKE ${like})`);
  }

  const base = f.view === 'triage'
    ? sql`SELECT m.id FROM (${tech.any ? tech.cveIds : sql`SELECT NULL::text WHERE false`}) AS m(id)
          WHERE NOT EXISTS (SELECT 1 FROM cve_trackers x WHERE x.project_id = ${project.id}::uuid AND x.cve_id = m.id)`
    : sql`SELECT cve_id AS id FROM cve_trackers WHERE project_id = ${project.id}::uuid`;
  // Most urgent first: closed CVEs that need another look, then KEV by due date, then by score. Closed ones by date.
  const order = f.view === 'closed' ? sql`t.updated_at DESC, b.id DESC`
    : sql`${f.view === 'open' ? sql`${FLAGGED} DESC,` : sql``} (k.cve_id IS NOT NULL) DESC, ${f.view === 'open' ? sql`k.due_date ASC` : sql`k.date_added DESC`} NULLS LAST, ${SCORE} DESC NULLS LAST, v.published_date DESC NULLS LAST, b.id DESC`;

  const [{ rows }, { rows: [counts] }, people] = await Promise.all([
    db.execute(sql`
      SELECT b.id, ${COLUMNS}, count(*) OVER ()::int AS total
      FROM (${base}) b
      LEFT JOIN cve_trackers t ON t.project_id = ${project.id}::uuid AND t.cve_id = b.id
      LEFT JOIN users u ON u.id = t.assignee_id ${facts(sql`b.id`)}
      ${where.length ? sql`WHERE ${sql.join(where, sql` AND `)}` : sql``}
      ORDER BY ${order} LIMIT ${TRACKER_PAGE_SIZE} OFFSET ${(f.page - 1) * TRACKER_PAGE_SIZE}`),
    db.execute(sql`
      SELECT count(*) FILTER (WHERE NOT ${CLOSED} OR ${FLAGGED})::int AS open, count(*) FILTER (WHERE ${CLOSED})::int AS closed, count(*) FILTER (WHERE ${FLAGGED})::int AS flagged
      FROM cve_trackers t LEFT JOIN vulnerabilities v ON v.id = t.cve_id LEFT JOIN cve_scores sc ON sc.cve_id = t.cve_id
      LEFT JOIN known_exploited_vulnerabilities k ON k.cve_id = t.cve_id WHERE t.project_id = ${project.id}::uuid`),
    projectPeople(db, project),
  ]);
  return {
    view: f.view, cves: rows.map(row => toCve(row, tech)), total: rows[0]?.total ?? 0, page: f.page, pageSize: TRACKER_PAGE_SIZE,
    counts: { open: counts.open, closed: counts.closed, flagged: counts.flagged }, people, followsTechnology: tech.any,
  };
}

/** One CVE in a project with its history, whether or not it is tracked yet. */
export async function getTracked(db: Executor, project: Project, cveId: unknown): Promise<TrackerDetail> {
  const id = String(cveId).toUpperCase();
  if (!CVE_ID.test(id)) throw new ProjectError(404, 'No such CVE.');
  const [{ rows }, { rows: events }, follows, people] = await Promise.all([
    db.execute(sql`
      SELECT b.id, ${COLUMNS} FROM (SELECT ${id}::text AS id) b
      LEFT JOIN cve_trackers t ON t.project_id = ${project.id}::uuid AND t.cve_id = b.id
      LEFT JOIN users u ON u.id = t.assignee_id ${facts(sql`b.id`)}
      WHERE v.id IS NOT NULL OR k.cve_id IS NOT NULL OR t.cve_id IS NOT NULL`),
    db.execute(sql`
      SELECT e.id::text AS id, e.changes, e.created_at, u.name FROM cve_tracker_events e LEFT JOIN users u ON u.id = e.user_id
      WHERE e.project_id = ${project.id}::uuid AND e.cve_id = ${id} ORDER BY e.id DESC LIMIT 200`),
    listFollows(db, project.id),
    projectPeople(db, project),
  ]);
  if (!rows[0]) throw new ProjectError(404, 'No such CVE.');
  return {
    cve: toCve(rows[0], matcher(follows)), people,
    events: events.map(e => ({ id: e.id, by: e.name ?? null, at: new Date(e.created_at).toISOString(), changes: e.changes })),
  };
}

function checkUpdate(input: Record<string, unknown>): TrackerUpdate {
  if (!Array.isArray(input.cveIds) || !input.cveIds.length) throw bad('Choose at least one CVE.', 'cveIds');
  if (input.cveIds.length > TRACKER_BULK_MAX) throw bad(`Change up to ${TRACKER_BULK_MAX} CVEs at a time.`, 'cveIds');
  if (!input.cveIds.every(id => typeof id === 'string' && CVE_ID.test(id))) throw bad('cveIds must be CVE ids.', 'cveIds');
  const update: TrackerUpdate = { cveIds: [...new Set(input.cveIds as string[])] };
  if (input.status !== undefined) {
    if (!isTrackerStatus(input.status)) throw bad('Unknown status.', 'status');
    update.status = input.status;
  }
  if (input.assigneeId !== undefined) {
    if (input.assigneeId !== null && !Number.isInteger(input.assigneeId)) throw bad('assigneeId must be a user id or null.', 'assigneeId');
    update.assigneeId = input.assigneeId as number | null;
  }
  if (input.note !== undefined) {
    if (typeof input.note !== 'string' || input.note.trim().length > TRACKER_NOTE_MAX) throw bad(`Notes can be up to ${TRACKER_NOTE_MAX} characters.`, 'note');
    update.note = input.note.trim();
  }
  if (input.reviewed === true) update.reviewed = true;
  if (update.status === undefined && update.assigneeId === undefined && update.note === undefined && !update.reviewed) throw bad('Nothing to change.', 'status');
  return update;
}

/**
 * Changes the status, assignee or note of one or more CVEs, starting to track those that were not,
 * and records who changed what. Setting what is already set records nothing.
 */
export async function updateTracked(database: Database, userId: number, project: Project, input: Record<string, unknown>): Promise<{ changed: number }> {
  const update = checkUpdate(input);
  return database.transaction(async (db: Executor) => {
    const people = await projectPeople(db, project);
    const assignee = update.assigneeId ? people.find(p => p.userId === update.assigneeId) : null;
    if (update.assigneeId && !assignee) throw bad('Only people who can see this project can be assigned.', 'assigneeId');

    const ids = list(update.cveIds);
    const { rows: [{ n }] } = await db.execute(sql`
      SELECT count(*)::int AS n FROM (SELECT id FROM vulnerabilities WHERE id IN (${ids}) UNION SELECT cve_id FROM known_exploited_vulnerabilities WHERE cve_id IN (${ids})
        UNION SELECT cve_id FROM cve_trackers WHERE project_id = ${project.id}::uuid AND cve_id IN (${ids})) known`);
    if (n !== update.cveIds.length) throw new ProjectError(404, 'No such CVE.');

    // Rows go in first and are then locked in id order, so two people changing the same CVEs wait
    // for each other and the history shows both changes.
    const { rows: fresh } = await db.execute(sql`
      INSERT INTO cve_trackers (project_id, cve_id, updated_by) SELECT ${project.id}::uuid, id, ${userId}::int
      FROM jsonb_array_elements_text(${JSON.stringify([...update.cveIds].sort())}::jsonb) AS id
      ON CONFLICT DO NOTHING RETURNING cve_id`);
    const isNew = new Set(fresh.map(r => r.cve_id));
    const { rows } = await db.execute(sql`
      SELECT t.cve_id, t.status, t.note, t.assignee_id, u.name AS assignee_name
      FROM cve_trackers t LEFT JOIN users u ON u.id = t.assignee_id
      WHERE t.project_id = ${project.id}::uuid AND t.cve_id IN (${ids}) ORDER BY t.cve_id FOR UPDATE OF t`);

    const events: { cve_id: string; changes: TrackerChange }[] = [];
    for (const row of rows) {
      const changes: TrackerChange = {};
      const from: TrackerStatus | null = isNew.has(row.cve_id) ? null : row.status;
      const to = update.status ?? (row.status as TrackerStatus);
      if (from !== to) changes.status = { from, to };
      if (update.assigneeId !== undefined && update.assigneeId !== row.assignee_id) changes.assignee = { from: row.assignee_name ?? null, to: assignee?.name ?? null };
      if (update.note !== undefined && update.note !== row.note) changes.note = true;
      if (update.reviewed && !changes.status && isClosed(row.status)) changes.reviewed = true;
      if (Object.keys(changes).length) events.push({ cve_id: row.cve_id, changes });
    }
    if (!events.length) return { changed: 0 };

    const changed = list(events.map(e => e.cve_id));
    // Closing, or looking again, notes the KEV status and score as they are now.
    const look = events.filter(e => e.changes.reviewed || (e.changes.status && isClosed(e.changes.status.to))).map(e => e.cve_id);
    await db.execute(sql`
      UPDATE cve_trackers SET status = ${update.status ? sql`${update.status}` : sql`status`},
        assignee_id = ${update.assigneeId === undefined ? sql`assignee_id` : sql`${update.assigneeId}::int`},
        note = ${update.note === undefined ? sql`note` : sql`${update.note}`}, updated_by = ${userId}::int, updated_at = now()
      WHERE project_id = ${project.id}::uuid AND cve_id IN (${changed})`);
    if (look.length) {
      await db.execute(sql`
        UPDATE cve_trackers x SET seen_kev = now_facts.kev, seen_score = now_facts.score
        FROM (SELECT t.cve_id, k.cve_id IS NOT NULL AS kev, ${SCORE} AS score FROM cve_trackers t ${facts(sql`t.cve_id`)}
              WHERE t.project_id = ${project.id}::uuid AND t.cve_id IN (${list(look)})) now_facts
        WHERE x.project_id = ${project.id}::uuid AND x.cve_id = now_facts.cve_id`);
    }
    await db.execute(sql`
      INSERT INTO cve_tracker_events (project_id, cve_id, user_id, changes)
      SELECT ${project.id}::uuid, e.cve_id, ${userId}::int, e.changes FROM jsonb_to_recordset(${JSON.stringify(events)}::jsonb) AS e(cve_id text, changes jsonb)`);
    return { changed: events.length };
  });
}
