import { sql, type SQL } from 'drizzle-orm';

// Dataset freshness (WHA-65). Sync jobs call recordDatasetSync when they finish, or
// recordDatasetFailure when they fail; GET /v1/status reads the result. A dataset counts as
// degraded when its last success is older than staleAfterHours, or its last run failed.

interface Executor { execute(query: SQL): Promise<{ rows: any[] }> }

export type DatasetId = 'cves' | 'kev' | 'epss' | 'cwes' | 'threat_actors' | 'news' | 'malware';

export interface DatasetDef {
  id: DatasetId;
  name: string;
  schedule: string;
  // null: a reference catalogue that changes rarely and is never stale.
  staleAfterHours: number | null;
  count: SQL;
}

// Thresholds come from real run times, not the cron lines: GitHub delays and drops scheduled runs.
// In December 2026 the hourly CVE job ran up to 21 hours apart and the 6-hourly news job up to 26.
export const DATASETS: DatasetDef[] = [
  { id: 'cves', name: 'CVEs', schedule: 'At least daily from NVD and CVE.org', staleAfterHours: 30, count: sql`SELECT count(*) FROM vulnerabilities` },
  { id: 'kev', name: 'CISA KEV', schedule: 'Daily from CISA', staleAfterHours: 30, count: sql`SELECT count(*) FROM known_exploited_vulnerabilities` },
  { id: 'epss', name: 'EPSS scores', schedule: 'Daily from FIRST, after it publishes', staleAfterHours: 36, count: sql`SELECT count(*) FROM vulnerabilities WHERE epss_score IS NOT NULL` },
  { id: 'cwes', name: 'CWE weaknesses', schedule: 'Reference catalogue, updated by hand', staleAfterHours: null, count: sql`SELECT count(*) FROM cwe_categories` },
  { id: 'threat_actors', name: 'Threat actors', schedule: 'Weekly from MITRE ATT&CK', staleAfterHours: 8 * 24, count: sql`SELECT count(*) FROM threat_groups` },
  { id: 'news', name: 'News', schedule: 'At least daily from security news feeds', staleAfterHours: 36, count: sql`SELECT count(*) FROM articles` },
  { id: 'malware', name: 'Malware families', schedule: 'Daily from MalwareBazaar', staleAfterHours: 36, count: sql`SELECT count(DISTINCT family_name) FROM malware_daily_stats` },
];

const byId = new Map(DATASETS.map(d => [d.id, d]));

// Records a successful run. The count is taken now, so it matches what the API serves.
export async function recordDatasetSync(db: Executor, id: DatasetId, options: { sourceUpdatedAt?: Date | string | null; now?: Date } = {}): Promise<void> {
  const def = byId.get(id);
  if (!def) throw new Error(`Unknown dataset ${id}`);
  const { rows } = await db.execute(def.count);
  const count = Number(rows[0]?.count ?? 0);
  const now = (options.now ?? new Date()).toISOString();
  const source = options.sourceUpdatedAt ? new Date(options.sourceUpdatedAt).toISOString() : null;
  await db.execute(sql`
    INSERT INTO dataset_status (dataset, last_synced_at, last_attempt_at, last_error, record_count, source_updated_at, updated_at)
    VALUES (${id}, ${now}::timestamptz, ${now}::timestamptz, NULL, ${count}, ${source}::timestamptz, now())
    ON CONFLICT (dataset) DO UPDATE SET
      last_synced_at = EXCLUDED.last_synced_at, last_attempt_at = EXCLUDED.last_attempt_at, last_error = NULL,
      record_count = EXCLUDED.record_count,
      source_updated_at = coalesce(EXCLUDED.source_updated_at, dataset_status.source_updated_at),
      updated_at = now()
  `);
}

// Records a failed run without touching the last success, so status shows both.
export async function recordDatasetFailure(db: Executor, id: DatasetId, error: unknown, now = new Date()): Promise<void> {
  const message = (error instanceof Error ? error.message : String(error)).slice(0, 500);
  await db.execute(sql`
    INSERT INTO dataset_status (dataset, last_attempt_at, last_error, updated_at)
    VALUES (${id}, ${now.toISOString()}::timestamptz, ${message}, now())
    ON CONFLICT (dataset) DO UPDATE SET last_attempt_at = EXCLUDED.last_attempt_at, last_error = EXCLUDED.last_error, updated_at = now()
  `);
}

// For jobs: records the outcome but never lets status bookkeeping fail the job itself.
export async function safely(task: Promise<void>, what: string): Promise<void> {
  try { await task; } catch (error) { console.error(`[dataset-status] could not record ${what}:`, error); }
}

export type DatasetState = 'ok' | 'degraded' | 'unknown';

export interface DatasetReport {
  id: DatasetId;
  name: string;
  status: DatasetState;
  last_synced_at: string | null;
  record_count: number | null;
  source_updated_at: string | null;
  stale_after_hours: number | null;
  schedule: string;
  message: string | null;
}

const iso = (v: unknown) => (v == null ? null : new Date(v as string).toISOString());

export function assess(def: DatasetDef, row: any | undefined, now: number): DatasetReport {
  const lastSynced = iso(row?.last_synced_at);
  const lastAttempt = iso(row?.last_attempt_at);
  let status: DatasetState = 'ok';
  let message: string | null = null;
  if (!lastSynced) {
    status = row?.last_error ? 'degraded' : 'unknown';
    message = row?.last_error ? 'The last sync failed and none has succeeded yet.' : 'No sync has been recorded yet.';
  } else if (def.staleAfterHours !== null && now - Date.parse(lastSynced) > def.staleAfterHours * 3_600_000) {
    status = 'degraded';
    message = `No successful sync in the last ${def.staleAfterHours} hours.`;
  } else if (row?.last_error && lastAttempt && Date.parse(lastAttempt) > Date.parse(lastSynced)) {
    status = 'degraded';
    message = 'The most recent sync failed; the data is from the last successful one.';
  }
  return {
    id: def.id,
    name: def.name,
    status,
    last_synced_at: lastSynced,
    record_count: row?.record_count == null ? null : Number(row.record_count),
    source_updated_at: iso(row?.source_updated_at),
    stale_after_hours: def.staleAfterHours,
    schedule: def.schedule,
    message,
  };
}

// The error text stays in the table for us; the public report gives only a plain message.
export async function datasetReports(db: Executor, now = Date.now()): Promise<DatasetReport[]> {
  const [{ rows }, news] = await Promise.all([
    db.execute(sql`SELECT dataset, last_synced_at, last_attempt_at, last_error, record_count, source_updated_at FROM dataset_status`),
    // News: the newest stored article stands in for the last sync. created_at holds UTC without a
    // zone, so it is converted here. The count is the planner's estimate, to avoid a full count.
    db.execute(sql`SELECT max(created_at) AT TIME ZONE 'UTC' AS last_synced_at, (SELECT reltuples::bigint FROM pg_class WHERE relname = 'articles') AS record_count FROM articles`),
  ]);
  const stored = new Map(rows.map(row => [row.dataset as string, row]));
  const newsRow = news.rows[0];
  return DATASETS.map(def => def.id === 'news'
    ? assess(def, { last_synced_at: newsRow?.last_synced_at ?? null, record_count: newsRow?.record_count != null && Number(newsRow.record_count) >= 0 ? newsRow.record_count : null }, now)
    : assess(def, stored.get(def.id), now));
}

export function overallStatus(reports: DatasetReport[]): 'ok' | 'degraded' {
  if (reports.some(r => r.status === 'degraded')) return 'degraded';
  return 'ok';
}
