/**
 * Data for the monthly CISA KEV report (WHA-30). Plain SQL over a neon client passed in, so the page
 * function (api/page.ts) and the JSON API (api/index.ts) share one set of queries and the numbers on the
 * server-rendered page match the app.
 */

import { availableMonths, buildKevReport, firstTimeVendors, isReportMonth, monthLabel, monthRange, shiftMonth, type KevReport, type KevReportEntry } from '../../client/src/lib/kev-report.js';
import type { Sql } from './hub-data.js';

const num = (value: unknown): number | null => (value === null || value === undefined || value === '' || !Number.isFinite(Number(value)) ? null : Number(value));

/** The report for a month that is over, or null if there is no report for that month. */
export async function getKevReport(query: Sql, month: string, now = new Date()): Promise<KevReport | null> {
  if (!isReportMonth(month, now)) return null;
  const { start, end } = monthRange(month);
  const seriesStart = `${shiftMonth(month, -11)}-01`;

  const [entryRows, seriesRows, vendorRows, totals] = await Promise.all([
    query`SELECT k.cve_id, k.vendor_project, k.product, k.vulnerability_name,
                 to_char(k.date_added, 'YYYY-MM-DD') AS date_added,
                 to_char(k.due_date, 'YYYY-MM-DD') AS due_date,
                 k.known_ransomware_campaign_use AS ransomware,
                 v.cvss_v3_score, v.epss_score,
                 to_char(v.published_date, 'YYYY-MM-DD') AS published,
                 k.updated_at
          FROM known_exploited_vulnerabilities k
          LEFT JOIN vulnerabilities v ON v.id = k.cve_id
          WHERE k.date_added >= ${start}::date AND k.date_added < ${end}::date
          ORDER BY k.date_added DESC, k.cve_id`,
    query`SELECT to_char(date_trunc('month', date_added), 'YYYY-MM') AS m, count(*)::int AS n,
                 count(*) FILTER (WHERE known_ransomware_campaign_use = 'Known')::int AS rw
          FROM known_exploited_vulnerabilities
          WHERE date_added >= ${seriesStart}::date AND date_added < ${end}::date
          GROUP BY 1`,
    query`SELECT vendor_project, to_char(min(date_added), 'YYYY-MM-DD') AS first_added
          FROM known_exploited_vulnerabilities
          WHERE date_added < ${end}::date
          GROUP BY vendor_project`,
    query`SELECT count(*)::int AS total, count(*) FILTER (WHERE known_ransomware_campaign_use = 'Known')::int AS known
          FROM known_exploited_vulnerabilities`,
  ]);

  const entries: KevReportEntry[] = (entryRows as any[]).map((r) => ({
    cveId: r.cve_id,
    vendor: r.vendor_project,
    product: r.product,
    name: r.vulnerability_name,
    dateAdded: r.date_added,
    dueDate: r.due_date ?? null,
    ransomware: r.ransomware === 'Known',
    cvssScore: num(r.cvss_v3_score),
    epss: num(r.epss_score),
    published: r.published ?? null,
  }));

  const byMonth = new Map((seriesRows as any[]).map((r) => [r.m as string, { count: Number(r.n), ransomware: Number(r.rw) }]));
  const series = Array.from({ length: 12 }, (_, i) => {
    const m = shiftMonth(month, i - 11);
    return { month: m, count: byMonth.get(m)?.count ?? 0, ransomware: byMonth.get(m)?.ransomware ?? 0 };
  });

  const updated = (entryRows as any[]).map((r) => Date.parse(r.updated_at)).filter((t) => Number.isFinite(t));
  return buildKevReport({
    month,
    entries,
    series,
    newVendors: firstTimeVendors((vendorRows as any[]).map((r) => ({ vendor: r.vendor_project, firstAdded: r.first_added })), month),
    catalog: { total: Number((totals as any[])[0]?.total ?? 0), ransomware: Number((totals as any[])[0]?.known ?? 0) },
    updatedAt: updated.length ? new Date(Math.max(...updated)).toISOString() : null,
  });
}

export interface KevReportIndexRow {
  month: string;
  label: string;
  total: number;
  ransomware: number;
  medianDays: number | null;
}

/** One row per month with a report, newest first. */
export async function getKevReportIndex(query: Sql, now = new Date()): Promise<KevReportIndexRow[]> {
  const months = availableMonths(now);
  if (months.length === 0) return [];
  const first = months[months.length - 1];
  const { end } = monthRange(months[0]);
  const rows = await query`SELECT to_char(date_trunc('month', k.date_added), 'YYYY-MM') AS m, count(*)::int AS n,
                                  count(*) FILTER (WHERE k.known_ransomware_campaign_use = 'Known')::int AS rw,
                                  percentile_cont(0.5) WITHIN GROUP (ORDER BY (k.date_added::date - v.published_date::date)) AS median_days
                           FROM known_exploited_vulnerabilities k
                           LEFT JOIN vulnerabilities v ON v.id = k.cve_id
                           WHERE k.date_added >= ${`${first}-01`}::date AND k.date_added < ${end}::date
                           GROUP BY 1`;
  const byMonth = new Map((rows as any[]).map((r) => [r.m as string, r]));
  return months.map((month) => {
    const r = byMonth.get(month);
    return { month, label: monthLabel(month), total: Number(r?.n ?? 0), ransomware: Number(r?.rw ?? 0), medianDays: r ? num(r.median_days) : null };
  });
}
