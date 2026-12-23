import { sql, type SQL } from 'drizzle-orm';
import {
  DEFAULT_REPORT_SETTINGS, checkReportSettings,
  type Report, type ReportListItem, type ReportSettings,
} from '../../shared/reports.js';
import { ProjectError } from '../projects.js';

// Reading reports and their settings (WHA-90). Callers resolve the project, and check access, first.

interface Executor { execute(query: SQL): Promise<{ rows: any[] }> }

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const LIST_LIMIT = 100;

const LIST_COLUMNS = sql`id, period, timezone, starts_on::text AS starts_on, ends_on::text AS ends_on, content->'counts' AS counts, created_at`;
const toItem = (row: any): ReportListItem => ({
  id: row.id, period: row.period, timezone: row.timezone, startsOn: row.starts_on, endsOn: row.ends_on, counts: row.counts, createdAt: new Date(row.created_at).toISOString(),
});

export async function getReportSettings(db: Executor, projectId: string): Promise<ReportSettings> {
  const { rows } = await db.execute(sql`SELECT daily, weekly, timezone FROM report_schedules WHERE project_id = ${projectId}::uuid`);
  return rows[0] ? { daily: rows[0].daily, weekly: rows[0].weekly, timezone: rows[0].timezone } : DEFAULT_REPORT_SETTINGS;
}

export async function saveReportSettings(db: Executor, projectId: string, input: unknown): Promise<ReportSettings> {
  const checked = checkReportSettings(input);
  if (!checked.ok) throw new ProjectError(400, checked.message, checked.field);
  const { daily, weekly, timezone } = checked.settings;
  // The browser and Postgres have their own lists of timezones; the job needs one Postgres knows.
  const { rows } = await db.execute(sql`SELECT 1 FROM pg_timezone_names WHERE lower(name) = lower(${timezone}) LIMIT 1`);
  if (!rows.length) throw new ProjectError(400, 'That timezone is not supported. Choose a nearby city.', 'timezone');
  await db.execute(sql`
    INSERT INTO report_schedules (project_id, daily, weekly, timezone) VALUES (${projectId}::uuid, ${daily}, ${weekly}, ${timezone})
    ON CONFLICT (project_id) DO UPDATE SET daily = EXCLUDED.daily, weekly = EXCLUDED.weekly, timezone = EXCLUDED.timezone, updated_at = now()`);
  return checked.settings;
}

/** The project's reports, newest first. */
export async function listReports(db: Executor, projectId: string): Promise<ReportListItem[]> {
  const { rows } = await db.execute(sql`
    SELECT ${LIST_COLUMNS} FROM reports WHERE project_id = ${projectId}::uuid
    ORDER BY reports.ends_on DESC, period DESC LIMIT ${LIST_LIMIT}`);
  return rows.map(toItem);
}

export async function getReport(db: Executor, projectId: string, id: string): Promise<Report> {
  const { rows } = UUID.test(id)
    ? await db.execute(sql`SELECT ${LIST_COLUMNS}, content, summary FROM reports WHERE id = ${id}::uuid AND project_id = ${projectId}::uuid`)
    : { rows: [] };
  if (!rows[0]) throw new ProjectError(404, 'No such report.');
  return { ...toItem(rows[0]), content: rows[0].content, summary: rows[0].summary };
}
