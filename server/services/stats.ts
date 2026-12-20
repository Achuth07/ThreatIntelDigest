import { sql, type SQL } from 'drizzle-orm';

// Dashboard statistics (WHA-64). The internal /api/stats/* handlers (through the storage layer)
// and the public GET /v1/stats/* and /v1/malware/* routes call these same functions, so the
// dashboard and the API cannot disagree.
//
// Results are cached in the server process for a few minutes (a serverless instance keeps its
// cache while it stays warm), on top of the Cache-Control headers each caller sets. Redis is not
// used; see the follow-up issue WHA-113.

export interface Executor { execute(query: SQL): Promise<{ rows: any[] }> }

// --- A small in-process cache ----------------------------------------------------------------

const entries = new Map<string, { expires: number; value: unknown }>();
const pending = new Map<string, Promise<unknown>>();
export const STATS_TTL_MS = 10 * 60 * 1000;

// Returns the cached value for key, or runs load once (concurrent callers share the same run).
// A failed load is not cached.
export async function cached<T>(key: string, load: () => Promise<T>, ttlMs = STATS_TTL_MS): Promise<T> {
  const hit = entries.get(key);
  if (hit && hit.expires > Date.now()) return hit.value as T;
  const running = pending.get(key);
  if (running) return running as Promise<T>;
  const run = load()
    .then(value => { entries.set(key, { expires: Date.now() + ttlMs, value }); return value; })
    .finally(() => pending.delete(key));
  pending.set(key, run);
  return run;
}

export function clearStatsCache() {
  entries.clear();
  pending.clear();
}

// --- CWE and industry statistics -------------------------------------------------------------

export interface CweStat { cweId: string; name: string; cveCount: number; kevCount: number; kevToCveRatio: number }

// The 25 weaknesses with the most CVEs. Counts come from the cwe_cve_counts rollup (refreshed
// after each hourly sync), not from a live scan of every CVE. Only CWE weaknesses count: the NVD
// placeholders (NVD-CWE-noinfo, NVD-CWE-Other) and MITRE's groupings are not weaknesses a team
// can act on, and they would otherwise top the list.
export function getTopCwes(db: Executor): Promise<CweStat[]> {
  return cached('top-cwes', async () => {
    const { rows } = await db.execute(sql`
      SELECT c.id AS cwe_id, c.name, n.cve_count, n.kev_count
      FROM cwe_cve_counts n JOIN cwe_categories c ON c.id = n.cwe_id
      WHERE c.kind = 'weakness' AND COALESCE(c.status, '') NOT IN ('Deprecated', 'Obsolete') AND n.cve_count > 0
      ORDER BY n.cve_count DESC, c.id
      LIMIT 25`);
    return rows.map(row => ({
      cweId: row.cwe_id as string,
      name: row.name as string,
      cveCount: Number(row.cve_count),
      kevCount: Number(row.kev_count),
      kevToCveRatio: Number(row.cve_count) > 0 ? Number(row.kev_count) / Number(row.cve_count) : 0,
    }));
  });
}

export interface NameCount { name: string; value: number }

// The 10 industries named most often in articles.
export function getIndustryStats(db: Executor): Promise<NameCount[]> {
  return cached('industries', async () => {
    const { rows } = await db.execute(sql`
      SELECT industry AS name, COUNT(*)::int AS value
      FROM (SELECT jsonb_array_elements_text(targeted_industries) AS industry FROM articles) t
      GROUP BY industry
      ORDER BY value DESC, industry
      LIMIT 10`);
    return rows.map(row => ({ name: row.name as string, value: Number(row.value) }));
  });
}

// --- Malware statistics (MalwareBazaar, via malware_daily_stats) -----------------------------

export const MAX_STATS_DAYS = 366;

export function getTopMalware(db: Executor, days: number): Promise<NameCount[]> {
  const span = Math.min(Math.max(Math.trunc(days) || 7, 1), MAX_STATS_DAYS);
  return cached(`top-malware:${span}`, async () => {
    const { rows } = await db.execute(sql`
      SELECT family_name AS name, SUM(sample_count)::int AS value
      FROM malware_daily_stats
      WHERE date >= now() - make_interval(days => ${span})
      GROUP BY family_name
      ORDER BY SUM(sample_count) DESC, family_name
      LIMIT 10`);
    return rows.map(row => ({ name: row.name as string, value: Number(row.value) }));
  });
}

export interface MalwareFamily { family: string; type: string | null; totalSamples: number; firstSeen: string; lastSeen: string }

// Every family with its total samples and first and last day seen. A few thousand rows, so the
// whole list is cached and the route filters and pages it in memory.
export function getMalwareFamilies(db: Executor): Promise<MalwareFamily[]> {
  return cached('malware-families', async () => {
    const { rows } = await db.execute(sql`
      SELECT family_name AS family, max(malware_type) AS type, SUM(sample_count)::int AS total_samples,
             min(date) AS first_seen, max(date) AS last_seen
      FROM malware_daily_stats
      WHERE family_name IS NOT NULL
      GROUP BY family_name`);
    return rows.map(row => ({
      family: row.family as string,
      type: (row.type as string | null) ?? null,
      totalSamples: Number(row.total_samples),
      firstSeen: new Date(row.first_seen).toISOString().slice(0, 10),
      lastSeen: new Date(row.last_seen).toISOString().slice(0, 10),
    }));
  });
}

export interface MalwareDay { date: string; samples: number }

// Samples per day between two dates (inclusive), for one family or, without one, for all of them
// together. Days with no samples are left out.
export function getMalwareDaily(db: Executor, q: { family?: string; type?: string; from: string; to: string }): Promise<MalwareDay[]> {
  return cached(`malware-daily:${q.family?.toLowerCase() ?? ''}:${q.type?.toLowerCase() ?? ''}:${q.from}:${q.to}`, async () => {
    const parts: SQL[] = [sql`date >= ${q.from}::date`, sql`date < (${q.to}::date + 1)`];
    if (q.family) parts.push(sql`lower(family_name) = ${q.family.toLowerCase()}`);
    if (q.type) parts.push(sql`lower(malware_type) = ${q.type.toLowerCase()}`);
    const { rows } = await db.execute(sql`
      SELECT date::date::text AS day, SUM(sample_count)::int AS samples
      FROM malware_daily_stats
      WHERE ${sql.join(parts, sql` AND `)}
      GROUP BY date::date
      ORDER BY date::date`);
    return rows.map(row => ({ date: row.day as string, samples: Number(row.samples) }));
  }, 5 * 60 * 1000);
}
