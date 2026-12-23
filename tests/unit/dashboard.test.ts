import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { useTestDb } from '../helpers/db.js';
import { r2 } from '../helpers/r2.js';
import { resetPageDataCache } from '../../server/services/cve-page-data.js';
import { getDashboardOverview, publishDashboard } from '../../server/services/dashboard.js';
import { snapshotApiResponse } from '../../server/services/page-snapshots.js';
import { clearStatsCache } from '../../server/services/stats.js';

const handle = useTestDb();
const NOW = new Date('2026-06-15T12:00:00Z');

// A Microsoft vendor with two Windows 10 builds, a Server release and the plain "windows" platform marker.
beforeAll(async () => {
  clearStatsCache();
  await handle.pg.exec(`
    DELETE FROM cve_products; DELETE FROM product_cve_counts; DELETE FROM vendor_stats; DELETE FROM known_exploited_vulnerabilities; DELETE FROM vulnerabilities;
    INSERT INTO vulnerabilities (id, published_date, last_modified_date, vuln_status, cvss_v3_severity, vendors) VALUES
      ('CVE-2019-0001', '2019-05-01', '2019-05-01', 'Analyzed', 'HIGH',     '["microsoft"]'),
      ('CVE-2025-0001', '2025-03-01', '2025-03-01', 'Analyzed', 'CRITICAL', '["microsoft"]'),
      ('CVE-2025-0002', '2025-09-01', '2025-09-01', 'Analyzed', 'LOW',      '["microsoft"]'),
      ('CVE-2026-0001', '2026-02-01', '2026-02-01', 'Analyzed', 'CRITICAL', '["microsoft"]'),
      ('CVE-2026-0002', '2026-06-01', '2026-06-01', 'Received', NULL,       '["microsoft"]'),
      ('CVE-2026-0003', '2026-06-02', '2026-06-02', 'Rejected', NULL,       '[]');
    INSERT INTO known_exploited_vulnerabilities (cve_id, vendor_project, product, vulnerability_name, date_added, short_description, required_action, due_date, known_ransomware_campaign_use) VALUES
      ('CVE-2026-0001', 'Microsoft', 'Windows', 'Test', '2026-02-03', 'x', 'x', '2026-02-20', 'Known'),
      ('CVE-2025-0001', 'Microsoft', 'Windows', 'Test', '2025-03-03', 'x', 'x', '2025-03-20', 'Unknown');
    INSERT INTO vendor_stats (slug, vendor, display_name, cve_count, kev_count, rank) VALUES ('microsoft', 'microsoft', 'Microsoft', 5, 2, 1);
    INSERT INTO vendors (id, slug, display_name) VALUES (9001, 'microsoft', 'Microsoft') ON CONFLICT (slug) DO UPDATE SET id = 9001;
    INSERT INTO products (id, vendor_id, slug, display_name) VALUES
      (9101, 9001, 'windows', 'Windows'), (9102, 9001, 'windows_10_1809', 'Windows 10 1809'), (9103, 9001, 'windows_10_22h2', 'Windows 10 22h2'), (9104, 9001, 'windows_server_2022', 'Windows Server 2022');
    INSERT INTO product_cve_counts (product_id, cve_count) VALUES (9101, 4), (9102, 2), (9103, 2), (9104, 1);
    INSERT INTO cve_products (cve_id, product_ids) VALUES
      ('CVE-2025-0001', '{9101,9102,9103}'), ('CVE-2026-0001', '{9101,9102}'), ('CVE-2026-0002', '{9103}'), ('CVE-2025-0002', '{9101,9104}');`);
});
beforeEach(() => resetPageDataCache());

describe('dashboard overview', () => {
  it('counts CVEs by year and severity without rejected ones', async () => {
    const o = await getDashboardOverview(handle.db as any, NOW);
    expect(o.totalCves).toBe(6);
    expect(o.thisYear).toEqual({ cves: 2, critical: 1 });
    expect(o.severity.at(-1)).toEqual({ year: 2026, critical: 1, high: 0, medium: 0, low: 0, unscored: 1 });
    expect(o.yearly[0]).toEqual({ year: 1999, count: 894 });
    expect(o.yearly.find(y => y.year === 2019)?.count).toBe(17305); // NVD's total, not our one stored row
    expect(o.yearly.slice(-2)).toEqual([{ year: 2025, count: 2 }, { year: 2026, count: 2 }]);
    expect(o.yearly.map(y => y.year)).toEqual(Array.from({ length: 28 }, (_, i) => 1999 + i));
  });

  it('compares with the same part of last year', async () => {
    expect((await getDashboardOverview(handle.db as any, NOW)).samePeriodLastYear).toEqual({ cves: 1, critical: 1 });
  });

  it('lists 24 months ending with the current one', async () => {
    const { monthly } = await getDashboardOverview(handle.db as any, NOW);
    expect(monthly).toHaveLength(24);
    expect(monthly[0].month).toBe('2024-07');
    expect(monthly.at(-1)).toEqual({ month: '2026-06', count: 1 });
  });

  it('groups Windows releases, counts a CVE once per group and drops the platform marker', async () => {
    const { products } = await getDashboardOverview(handle.db as any, NOW);
    expect(products.map(p => [p.name, p.cves, p.cvesThisYear])).toEqual([['Windows 10', 3, 2], ['Windows Server', 1, 0]]);
    expect(products[0]).toMatchObject({ vendorSlug: 'microsoft', hasVendorPage: true });
  });

  it('reports vendors and exploited CVEs', async () => {
    const o = await getDashboardOverview(handle.db as any, NOW);
    expect(o.vendors).toEqual([{ slug: 'microsoft', name: 'Microsoft', cves: 5, cvesThisYear: 2, kev: 2 }]);
    expect(o.kev).toEqual({ total: 2, addedThisYear: 1, ransomware: 1, byYear: [{ year: 2025, count: 1 }, { year: 2026, count: 1 }] });
  });

  it('is served from R2 once published, and left to the database before that', async () => {
    expect(await snapshotApiResponse('/api/stats/overview', 'GET')).toBeNull();
    const published = await publishDashboard(handle.db as any, NOW);
    resetPageDataCache();
    expect(await snapshotApiResponse('/api/stats/overview', 'GET')).toMatchObject({ status: 200, body: { generatedAt: published.generatedAt, year: 2026 } });
    expect(r2.pageData.has('pages/dashboard.json')).toBe(true);
  });
});
