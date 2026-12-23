import { sql, type SQL } from 'drizzle-orm';
import { DEFAULT_ALERT_SETTINGS } from '../../shared/alerts.js';
import type { Follow } from '../../shared/follows.js';
import {
  REPORT_CVE_LIMIT, REPORT_NEWS_LIMIT,
  type ReportActor, type ReportContent, type ReportCve, type ReportDue, type ReportPeriod,
} from '../../shared/reports.js';
import { shortSummary } from '../api-v1/lib/text.js';
import { techMatcher } from '../follows.js';
import { loadEvents, matchUser } from '../notifications/alerts.js';

// What goes in a project report (WHA-90): the events of the period that match what the project
// follows. Matching is the alert engine's (matchUser), so a report and the alerts agree.

interface Executor { execute(query: SQL): Promise<{ rows: any[] }> }

/**
 * How far past the end of the period CISA due dates are listed. Dates inside the period are listed
 * too: CISA often gives three days, so an entry can be added and fall due within one week.
 */
export const DUE_AHEAD_DAYS: Record<ReportPeriod, number> = { daily: 7, weekly: 14 };

export interface Window {
  period: ReportPeriod;
  timezone: string;
  /** Instants, as Postgres text. */
  from: string;
  until: string;
  /** First and last local dates covered. */
  startsOn: string;
  endsOn: string;
}

/** The last full day, or Monday-to-Sunday week, in a timezone. Postgres does the clock changes. */
export async function lastFullPeriod(db: Executor, period: ReportPeriod, timezone: string, now: Date): Promise<Window> {
  const unit = period === 'daily' ? 'day' : 'week';
  const { rows: [row] } = await db.execute(sql`
    WITH local AS (SELECT date_trunc(${unit}, ${now.toISOString()}::timestamptz AT TIME ZONE ${timezone}) AS stop)
    SELECT ((stop - ${`1 ${unit}`}::interval) AT TIME ZONE ${timezone})::text AS "from", (stop AT TIME ZONE ${timezone})::text AS until,
           to_char(stop - ${`1 ${unit}`}::interval, 'YYYY-MM-DD') AS starts_on, to_char(stop - interval '1 day', 'YYYY-MM-DD') AS ends_on
    FROM local`);
  return { period, timezone, from: row.from, until: row.until, startsOn: row.starts_on, endsOn: row.ends_on };
}

/** The events of a period, for every project. Projects in the same timezone share one load. */
export const loadPeriod = (db: Executor, window: Window) => loadEvents(db, window.from, window.until, [0]); // user 0: no keywords

/** The description stored for search: "<CVE id> <description> <vendor product ...>". Drops both ends. */
export function descriptionOf(cveId: string, searchText: string | null): string | null {
  const text = (searchText ?? '').replace(cveId, '').trim();
  const end = Math.max(text.lastIndexOf('. '), text.endsWith('.') ? text.length - 1 : -1);
  return shortSummary(end > 0 ? text.slice(0, end + 1) : text, 300);
}

const list = (values: unknown[]) => sql.join(values.map(value => sql`${value}`), sql`, `);

export async function buildContent(db: Executor, follows: Follow[], window: Window, events: Awaited<ReturnType<typeof loadPeriod>>): Promise<ReportContent> {
  // A report is about the whole period, so follows count from its start even when added since.
  const matched = matchUser(events, follows.map(f => ({ ...f, createdAt: new Date(0).toISOString() })), [], DEFAULT_ALERT_SETTINGS);
  const cveAlerts = matched.filter(a => a.type === 'cve');
  const stories = matched.filter(a => a.type === 'news');
  const shown = cveAlerts.slice(0, REPORT_CVE_LIMIT);

  const descriptions = new Map<string, string | null>();
  if (shown.length) {
    const { rows } = await db.execute(sql`SELECT id, left(search_vector, 1500) AS text FROM vulnerabilities WHERE id IN (${list(shown.map(a => a.id))})`);
    for (const row of rows) descriptions.set(row.id, descriptionOf(row.id, row.text));
  }
  const cves: ReportCve[] = shown.map(alert => ({
    id: alert.id, name: alert.cve!.name, description: descriptions.get(alert.id) ?? null, cvss: alert.cve!.score, epss: alert.cve!.epss,
    kev: alert.cve!.isKev, ransomware: alert.cve!.ransomware, changes: alert.changes, matched: alert.reasons,
  }));

  const tech = techMatcher(follows.filter(f => f.type === 'product'), follows.filter(f => f.type === 'vendor'));
  let due: ReportDue[] = [];
  if (tech.any) {
    const { rows } = await db.execute(sql`
      SELECT k.cve_id, k.vulnerability_name, to_char(k.due_date, 'YYYY-MM-DD') AS due_date, k.known_ransomware_campaign_use = 'Known' AS ransomware, cp.product_ids, v.vendors
      FROM known_exploited_vulnerabilities k
      LEFT JOIN cve_products cp ON cp.cve_id = k.cve_id LEFT JOIN vulnerabilities v ON v.id = k.cve_id
      WHERE k.cve_id IN (${tech.cveIds}) AND k.due_date >= ${window.startsOn}::date AND k.due_date <= ${window.endsOn}::date + ${DUE_AHEAD_DAYS[window.period]}::int
      ORDER BY k.due_date, k.cve_id LIMIT 100`);
    due = rows.map(row => ({ id: row.cve_id, name: row.vulnerability_name, dueDate: row.due_date, ransomware: row.ransomware === true, matched: tech.reasons(row.product_ids, row.vendors) }));
  }

  return {
    counts: {
      cves: cveAlerts.length,
      newCves: cveAlerts.filter(a => a.changes.includes('new_cve')).length,
      critical: cveAlerts.filter(a => (a.cve!.score ?? 0) >= 9).length,
      kevAdded: cveAlerts.filter(a => a.changes.includes('kev_added')).length,
      due: due.length,
      news: stories.length,
    },
    cves,
    due,
    news: stories.slice(0, REPORT_NEWS_LIMIT).map(({ news, reasons }) => ({
      title: news!.title, url: /^https?:\/\//i.test(news!.url) ? news!.url : '', source: news!.source, publishedAt: new Date(news!.at).toISOString(), matched: reasons,
    })),
    actors: await actorActivity(db, follows, cves, stories.flatMap(s => s.news!.actors)),
  };
}

/** Followed actors in the period's news, and any actor known to have used a CVE in the report. */
async function actorActivity(db: Executor, follows: Follow[], cves: ReportCve[], mentions: string[]): Promise<ReportActor[]> {
  const followed = new Set(follows.filter(f => f.type === 'actor').map(f => f.target));
  const counts = new Map<string, number>();
  for (const slug of mentions) counts.set(slug, (counts.get(slug) ?? 0) + 1);
  const named = [...counts.keys()].filter(slug => followed.has(slug));
  if (!named.length && !cves.length) return [];
  const { rows } = await db.execute(sql`
    SELECT t.slug, t.name, array_remove(array_agg(DISTINCT ac.cve_id ORDER BY ac.cve_id), NULL) AS cves
    FROM threat_groups t
    LEFT JOIN actor_cves ac ON ac.threat_group_id = t.id AND ac.cve_id IN (${list(cves.length ? cves.map(c => c.id) : [''])})
    WHERE t.slug IS NOT NULL AND (ac.cve_id IS NOT NULL ${named.length ? sql`OR t.slug IN (${list(named)})` : sql``})
    GROUP BY t.slug, t.name`);
  return rows
    .map(row => ({ slug: row.slug, name: row.name, followed: followed.has(row.slug), stories: counts.get(row.slug) ?? 0, cves: row.cves ?? [] }))
    .sort((a, b) => Number(b.followed) - Number(a.followed) || b.cves.length - a.cves.length || b.stories - a.stories || a.name.localeCompare(b.name))
    .slice(0, 30);
}
