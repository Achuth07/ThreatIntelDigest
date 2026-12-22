import { sql } from 'drizzle-orm';
import type { DashboardOverview, SeverityYear, YearCount } from '../../shared/dashboard.js';
import { prettifyVendor } from './hub-data.js';
import { writePageData } from './r2.js';
import { getIndustryStats, getTopCwes, getTopMalware, type Executor } from './stats.js';

// Everything on /dashboard in one object (WHA-114). The nightly hub job writes it to R2
// (page-data/pages/dashboard.json) and GET /api/stats/overview serves that file, so opening the
// dashboard does not wake Postgres. The queries below run once a day, or when the file is missing.

/** The first year the database holds in full. Older rows are only the exploited or updated CVEs. */
export const FIRST_FULL_YEAR = 2021;

// CVEs published per year before that, from the NVD API (noRejected, by publication date), read on
// 22 December 2026. The same query for 2021 gives 20,149, exactly what the database holds.
const NVD_YEARLY: Record<number, number> = {
  1999: 894, 2000: 1019, 2001: 1676, 2002: 2156, 2003: 1527, 2004: 2451, 2005: 4932, 2006: 6608,
  2007: 6516, 2008: 5632, 2009: 5732, 2010: 4639, 2011: 4150, 2012: 5288, 2013: 5187, 2014: 7928,
  2015: 6494, 2016: 6449, 2017: 14642, 2018: 16510, 2019: 17305, 2020: 18322,
};

const TOP = 10;
const MONTHS = 24;

// Names the CPE slug gets wrong.
const PRODUCT_NAMES: Record<string, string> = {
  iphone_os: 'iOS', ipados: 'iPadOS', watchos: 'watchOS', tvos: 'tvOS', visionos: 'visionOS',
};

const monthKey = (date: Date) => date.toISOString().slice(0, 7);

export async function getDashboardOverview(db: Executor, now = new Date()): Promise<DashboardOverview> {
  const year = now.getUTCFullYear();
  const yearStart = `${year}-01-01`;
  const lastYearStart = `${year - 1}-01-01`;
  const lastYearNow = new Date(now);
  lastYearNow.setUTCFullYear(year - 1);
  const rows = async (query: ReturnType<typeof sql>) => (await db.execute(query)).rows;

  const [months, lastYear, total, kevYears, ransomware, vendors, vendorsThisYear, products, weaknesses, industries, m7, m30, m90, m365] = await Promise.all([
    rows(sql`
      SELECT to_char(published_date, 'YYYY-MM') AS month, count(*)::int AS n,
             count(*) FILTER (WHERE cvss_v3_severity = 'CRITICAL')::int AS critical,
             count(*) FILTER (WHERE cvss_v3_severity = 'HIGH')::int AS high,
             count(*) FILTER (WHERE cvss_v3_severity = 'MEDIUM')::int AS medium,
             count(*) FILTER (WHERE cvss_v3_severity = 'LOW')::int AS low
      FROM vulnerabilities
      WHERE published_date >= ${`${FIRST_FULL_YEAR}-01-01`}::timestamp AND vuln_status <> 'Rejected'
      GROUP BY 1 ORDER BY 1`),
    rows(sql`
      SELECT count(*)::int AS n, count(*) FILTER (WHERE cvss_v3_severity = 'CRITICAL')::int AS critical
      FROM vulnerabilities
      WHERE published_date >= ${lastYearStart}::timestamp AND published_date < ${lastYearNow.toISOString().slice(0, 19)}::timestamp
        AND vuln_status <> 'Rejected'`),
    rows(sql`SELECT count(*)::int AS n FROM vulnerabilities`),
    rows(sql`SELECT extract(year FROM date_added)::int AS year, count(*)::int AS n FROM known_exploited_vulnerabilities GROUP BY 1 ORDER BY 1`),
    rows(sql`SELECT count(*)::int AS n FROM known_exploited_vulnerabilities WHERE known_ransomware_campaign_use = 'Known'`),
    // The figures on the vendor pages.
    rows(sql`SELECT slug, vendor, display_name, cve_count, kev_count FROM vendor_stats ORDER BY rank LIMIT ${TOP}`),
    rows(sql`
      SELECT s.slug, count(*)::int AS n
      FROM vulnerabilities v CROSS JOIN LATERAL jsonb_array_elements_text(v.vendors) AS e(vendor)
      JOIN (SELECT slug, vendor FROM vendor_stats ORDER BY rank LIMIT ${TOP}) s ON s.vendor = e.vendor
      WHERE v.published_date >= ${yearStart}::timestamp
      GROUP BY s.slug`),
    // Windows releases are separate CPE products and would take most of the list, so they count as
    // Windows 10, Windows 11 and Windows Server. The plain "windows" product is left out: NVD uses it
    // to say what other software runs on (5,831 CVEs, 32 of them Microsoft's alone).
    rows(sql`
      WITH ranked AS (
        SELECT p.id, v.slug AS vendor, p.display_name,
               CASE WHEN v.slug = 'microsoft' THEN COALESCE(substring(p.slug FROM '^(windows_server|windows_10|windows_11)(?:_|$)'), p.slug) ELSE p.slug END AS family
        FROM products p JOIN vendors v ON v.id = p.vendor_id
        WHERE NOT (v.slug = 'microsoft' AND p.slug = 'windows')
          AND p.id IN (SELECT product_id FROM product_cve_counts WHERE cve_count > 0 ORDER BY cve_count DESC LIMIT 200)
      )
      SELECT r.vendor, r.family, min(r.display_name) AS display_name, min(s.slug) AS vendor_page, min(s.display_name) AS vendor_name,
             count(DISTINCT cp.cve_id)::int AS n,
             count(DISTINCT cp.cve_id) FILTER (WHERE c.published_date >= ${yearStart}::timestamp)::int AS this_year
      FROM cve_products cp
      CROSS JOIN LATERAL unnest(cp.product_ids) AS pid
      JOIN ranked r ON r.id = pid
      JOIN vulnerabilities c ON c.id = cp.cve_id
      LEFT JOIN vendor_stats s ON s.vendor = r.vendor
      GROUP BY r.vendor, r.family
      ORDER BY n DESC, r.family
      LIMIT ${TOP}`),
    getTopCwes(db),
    getIndustryStats(db),
    getTopMalware(db, 7),
    getTopMalware(db, 30),
    getTopMalware(db, 90),
    getTopMalware(db, 365),
  ]);

  const severity: SeverityYear[] = [];
  const perMonth = new Map<string, number>();
  for (let y = FIRST_FULL_YEAR; y <= year; y++) severity.push({ year: y, critical: 0, high: 0, medium: 0, low: 0, unscored: 0 });
  for (const row of months) {
    perMonth.set(row.month, Number(row.n));
    const entry = severity[Number(row.month.slice(0, 4)) - FIRST_FULL_YEAR];
    if (!entry) continue; // dated in a later year
    const [critical, high, medium, low] = [row.critical, row.high, row.medium, row.low].map(Number);
    entry.critical += critical;
    entry.high += high;
    entry.medium += medium;
    entry.low += low;
    entry.unscored += Number(row.n) - critical - high - medium - low;
  }
  const yearTotal = (s: SeverityYear) => s.critical + s.high + s.medium + s.low + s.unscored;
  const yearly: YearCount[] = [
    ...Object.entries(NVD_YEARLY).map(([y, count]) => ({ year: Number(y), count })),
    ...severity.map(s => ({ year: s.year, count: yearTotal(s) })),
  ];
  const current = severity[severity.length - 1];
  const kevByYear = kevYears.map(row => ({ year: Number(row.year), count: Number(row.n) }));
  const thisYearByVendor = new Map(vendorsThisYear.map(row => [row.slug, Number(row.n)]));

  return {
    generatedAt: now.toISOString(),
    year,
    totalCves: Number(total[0].n),
    thisYear: { cves: yearTotal(current), critical: current.critical },
    samePeriodLastYear: { cves: Number(lastYear[0].n), critical: Number(lastYear[0].critical) },
    kev: {
      total: kevByYear.reduce((sum, k) => sum + k.count, 0),
      addedThisYear: kevByYear.find(k => k.year === year)?.count ?? 0,
      ransomware: Number(ransomware[0].n),
      byYear: kevByYear,
    },
    yearly,
    severity,
    monthly: Array.from({ length: MONTHS }, (_, i) => {
      const month = monthKey(new Date(Date.UTC(year, now.getUTCMonth() - (MONTHS - 1) + i, 1)));
      return { month, count: perMonth.get(month) ?? 0 };
    }),
    vendors: vendors.map(row => ({
      slug: row.slug, name: row.display_name, cves: Number(row.cve_count), cvesThisYear: thisYearByVendor.get(row.slug) ?? 0, kev: Number(row.kev_count),
    })),
    products: products.map(row => ({
      name: PRODUCT_NAMES[row.family] ?? (row.vendor === 'microsoft' && /^windows_(server|10|11)$/.test(row.family) ? prettifyFamily(row.family) : row.display_name),
      vendorSlug: row.vendor_page ?? row.vendor,
      vendorName: row.vendor_name ?? prettifyVendor(row.vendor),
      hasVendorPage: row.vendor_page !== null,
      cves: Number(row.n),
      cvesThisYear: Number(row.this_year),
    })),
    weaknesses: weaknesses.map(({ cweId, name, cveCount, kevCount }) => ({ cweId, name, cveCount, kevCount })),
    industries,
    malware: { '7': m7, '30': m30, '90': m90, '365': m365 },
  };
}

const prettifyFamily = (family: string) => family.split('_').map(word => word[0].toUpperCase() + word.slice(1)).join(' ');

export async function publishDashboard(db: Executor, now = new Date()): Promise<DashboardOverview> {
  const overview = await getDashboardOverview(db, now);
  if (!overview.totalCves || !overview.vendors.length || !overview.products.length) throw new Error('A dashboard list is empty; keeping the published copy');
  await writePageData('pages/dashboard.json', overview);
  return overview;
}
