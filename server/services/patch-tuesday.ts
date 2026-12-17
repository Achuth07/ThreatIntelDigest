/**
 * Data for the monthly Patch Tuesday report (WHA-27). A daily job reads Microsoft's Security Update Guide
 * (the MSRC CVRF feed, a 20 to 35 MB file per month), reduces it to a small snapshot, joins KEV and EPSS
 * from Postgres, and stores the snapshot in R2. The pages read only R2, so crawlers never wake the database.
 */

import { readPageData, writePageData } from './r2.js';
import {
  PATCH_TUESDAY_REFRESH_DAYS,
  availableMonths,
  isMonthSlug,
  monthLabel,
  patchTuesdayDate,
  type PatchTuesdayIndexRow,
  type PatchTuesdayReport,
  type PatchTuesdayRow,
} from '../../client/src/lib/patch-tuesday.js';
import type { Sql } from './hub-data.js';

const MONTHS_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const SEVERITY_ORDER = ['Critical', 'Important', 'Moderate', 'Low'];
const num = (value: unknown): number | null => (value === null || value === undefined || value === '' || !Number.isFinite(Number(value)) ? null : Number(value));

/** Microsoft's id for a month's document, for example 2026-Dec. */
export const cvrfId = (month: string) => `${month.slice(0, 4)}-${MONTHS_SHORT[Number(month.slice(5)) - 1]}`;

export interface CvrfRecord {
  cve: string;
  title: string;
  severity: string | null;
  impact: string | null;
  cvss: number | null;
  exploited: boolean;
  disclosed: boolean;
  azureLinux: boolean;
}

/** Reads the parts of the CVRF document the report uses: CVEs whose first revision is on releaseDate. */
export function reduceCvrf(doc: any, releaseDate: string): CvrfRecord[] {
  const records: CvrfRecord[] = [];
  for (const v of doc?.Vulnerability ?? []) {
    const cve = String(v.CVE ?? '');
    if (!/^CVE-\d{4}-\d{4,}$/.test(cve)) continue;
    const first = (v.RevisionHistory ?? []).map((r: any) => String(r.Date ?? '')).sort()[0] ?? '';
    if (first.slice(0, 10) !== releaseDate) continue;

    const threats: any[] = v.Threats ?? [];
    const flags = threats.filter((t) => t.Type === 1).map((t) => String(t.Description?.Value ?? '')).join(';');
    const severities = new Set(threats.filter((t) => t.Type === 3).map((t) => t.Description?.Value));
    const impact = threats.find((t) => t.Type === 0 && t.Description?.Value)?.Description.Value ?? null;
    const scores = (v.CVSSScoreSets ?? []).map((s: any) => num(s.BaseScore)).filter((n: number | null): n is number => n !== null);
    records.push({
      cve,
      title: String(v.Title?.Value ?? cve),
      severity: SEVERITY_ORDER.find((s) => severities.has(s)) ?? null,
      impact,
      cvss: scores.length ? Math.max(...scores) : null,
      exploited: flags.includes('Exploited:Yes'),
      disclosed: flags.includes('Publicly Disclosed:Yes'),
      azureLinux: (v.Notes ?? []).some((n: any) => n.Title === 'Mariner'),
    });
  }
  return records;
}

export interface EnrichedLookup {
  epss: Map<string, number | null>;
  kev: Map<string, string>;
}

/** Builds the stored snapshot from the reduced records and the KEV and EPSS lookups. */
export function buildReport(month: string, records: CvrfRecord[], lookup: EnrichedLookup, meta: { generatedAt: string; sourceUpdated: string | null }): PatchTuesdayReport {
  const row = (r: CvrfRecord): PatchTuesdayRow => ({
    cve: r.cve,
    title: r.title,
    severity: r.severity,
    impact: r.impact,
    cvss: r.cvss,
    exploited: r.exploited,
    disclosed: r.disclosed,
    inKev: lookup.kev.has(r.cve),
    kevAdded: lookup.kev.get(r.cve) ?? null,
    epss: lookup.epss.get(r.cve) ?? null,
  });
  const products = records.filter((r) => !r.azureLinux);
  const severity = { critical: 0, important: 0, moderate: 0, low: 0, unrated: 0 };
  for (const r of products) {
    const key = (r.severity ?? 'unrated').toLowerCase() as keyof typeof severity;
    severity[key] += 1;
  }
  const impactCounts = new Map<string, number>();
  for (const r of products) impactCounts.set(r.impact ?? 'Not stated', (impactCounts.get(r.impact ?? 'Not stated') ?? 0) + 1);
  const scored = products.filter((r) => lookup.epss.get(r.cve) !== undefined && lookup.epss.get(r.cve) !== null);
  const byEpss = (a: PatchTuesdayRow, b: PatchTuesdayRow) => (b.epss ?? -1) - (a.epss ?? -1) || a.cve.localeCompare(b.cve);

  return {
    month,
    label: monthLabel(month),
    releaseDate: patchTuesdayDate(month),
    generatedAt: meta.generatedAt,
    sourceUpdated: meta.sourceUpdated,
    total: records.length,
    azureLinux: records.length - products.length,
    microsoft: products.length,
    severity,
    impacts: [...impactCounts].map(([label, count]) => ({ label, count })).sort((a, b) => b.count - a.count || a.label.localeCompare(b.label)),
    exploitedCount: records.filter((r) => r.exploited).length,
    disclosedCount: records.filter((r) => r.disclosed).length,
    kevCount: records.filter((r) => lookup.kev.has(r.cve)).length,
    epss10: scored.filter((r) => (lookup.epss.get(r.cve) ?? 0) >= 0.1).length,
    epssKnown: scored.length,
    exploited: records.filter((r) => r.exploited).map(row).sort(byEpss),
    disclosed: records.filter((r) => r.disclosed && !r.exploited).map(row).sort(byEpss),
    topEpss: products.filter((r) => !r.exploited && lookup.epss.get(r.cve) !== undefined && lookup.epss.get(r.cve) !== null).map(row).sort(byEpss).slice(0, 10),
  };
}

const reportKey = (month: string) => `patch-tuesday/${month}`;
const INDEX_KEY = 'patch-tuesday/index';

export const readPatchTuesdayReport = (month: string) => (isMonthSlug(month) ? readPageData<PatchTuesdayReport>(reportKey(month)) : Promise.resolve(null));
export async function readPatchTuesdayIndex(): Promise<PatchTuesdayIndexRow[]> {
  return (await readPageData<PatchTuesdayIndexRow[]>(INDEX_KEY)) ?? [];
}

async function fetchCvrf(month: string): Promise<any | null> {
  const res = await fetch(`https://api.msrc.microsoft.com/cvrf/v3.0/cvrf/${cvrfId(month)}`, { headers: { Accept: 'application/json' } });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`MSRC answered ${res.status} for ${cvrfId(month)}`);
  return res.json();
}

async function lookups(query: Sql, ids: string[]): Promise<EnrichedLookup> {
  const [epssRows, kevRows] = await Promise.all([
    query`SELECT id, epss_score FROM vulnerabilities WHERE id = ANY(${ids})`,
    query`SELECT cve_id, to_char(date_added, 'YYYY-MM-DD') AS date_added FROM known_exploited_vulnerabilities WHERE cve_id = ANY(${ids})`,
  ]);
  return {
    epss: new Map((epssRows as any[]).map((r) => [r.id as string, num(r.epss_score)])),
    kev: new Map((kevRows as any[]).map((r) => [r.cve_id as string, r.date_added as string])),
  };
}

/** Builds and stores one month's snapshot. Returns null when Microsoft has no document for the month. */
export async function generatePatchTuesday(query: Sql, month: string, now = new Date()): Promise<PatchTuesdayReport | null> {
  const doc = await fetchCvrf(month);
  if (!doc) return null;
  const records = reduceCvrf(doc, patchTuesdayDate(month));
  if (!records.length) return null;
  const lookup = await lookups(query, records.map((r) => r.cve));
  const report = buildReport(month, records, lookup, {
    generatedAt: now.toISOString(),
    sourceUpdated: doc?.DocumentTracking?.CurrentReleaseDate ?? null,
  });
  await writePageData(reportKey(month), report);

  const index = (await readPatchTuesdayIndex()).filter((r) => r.month !== month);
  index.push({ month, label: report.label, releaseDate: report.releaseDate, total: report.total, microsoft: report.microsoft, azureLinux: report.azureLinux, exploitedCount: report.exploitedCount });
  index.sort((a, b) => b.month.localeCompare(a.month));
  await writePageData(INDEX_KEY, index);
  return report;
}

const DAY_MS = 24 * 60 * 60 * 1000;

/** Which months need a new snapshot: none stored yet, or still inside the refresh window and older than 20 hours. */
export function monthsToRefresh(now: Date, stored: Map<string, string>): string[] {
  return availableMonths(now).filter((month) => {
    const generatedAt = stored.get(month);
    if (!generatedAt) return true;
    const sinceRelease = now.getTime() - new Date(`${patchTuesdayDate(month)}T00:00:00Z`).getTime();
    return sinceRelease < PATCH_TUESDAY_REFRESH_DAYS * DAY_MS && now.getTime() - new Date(generatedAt).getTime() > 20 * 60 * 60 * 1000;
  });
}

/** The daily job. Builds what is missing or due, newest first, and stops starting new months after the time budget. */
export async function refreshPatchTuesday(query: Sql, now = new Date(), budgetMs = 25_000): Promise<{ built: string[]; skipped: string[]; failed: { month: string; error: string }[] }> {
  const started = Date.now();
  const stored = new Map<string, string>();
  for (const month of availableMonths(now)) {
    const report = await readPatchTuesdayReport(month);
    if (report) stored.set(month, report.generatedAt);
  }
  const due = monthsToRefresh(now, stored);
  const result = { built: [] as string[], skipped: [] as string[], failed: [] as { month: string; error: string }[] };
  for (const month of due) {
    if (Date.now() - started > budgetMs) {
      result.skipped.push(month);
      continue;
    }
    try {
      if (await generatePatchTuesday(query, month, now)) result.built.push(month);
      else result.skipped.push(month);
    } catch (error) {
      result.failed.push({ month, error: error instanceof Error ? error.message : String(error) });
    }
  }
  return result;
}
