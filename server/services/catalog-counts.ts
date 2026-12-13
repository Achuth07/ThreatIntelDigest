import { sql, type SQL } from 'drizzle-orm';

// Refreshes vendor_cve_counts and product_cve_counts (migration 017, WHA-61). Each refresh reads
// every CVE once per table (well under a second each on 290k CVEs) and writes only rows whose
// counts changed, so an hourly run leaves almost no dead rows behind.

interface Executor { execute(query: SQL): Promise<{ rows: any[]; rowCount?: number | null }> }

export async function refreshVendorCounts(db: Executor): Promise<number> {
  const result = await db.execute(sql`
    INSERT INTO vendor_cve_counts (vendor_id, cve_count, kev_count, product_count, updated_at)
    SELECT ve.id, COALESCE(c.cves, 0), COALESCE(c.kevs, 0), COALESCE(p.products, 0), now()
    FROM vendors ve
    LEFT JOIN (
      SELECT e.vendor, count(DISTINCT v.id)::int AS cves, count(DISTINCT k.cve_id)::int AS kevs
      FROM vulnerabilities v
      CROSS JOIN LATERAL jsonb_array_elements_text(v.vendors) AS e(vendor)
      LEFT JOIN known_exploited_vulnerabilities k ON k.cve_id = v.id
      GROUP BY e.vendor
    ) c ON c.vendor = ve.slug
    LEFT JOIN (SELECT vendor_id, count(*)::int AS products FROM products GROUP BY vendor_id) p ON p.vendor_id = ve.id
    ON CONFLICT (vendor_id) DO UPDATE SET
      cve_count = EXCLUDED.cve_count, kev_count = EXCLUDED.kev_count, product_count = EXCLUDED.product_count, updated_at = now()
    WHERE (vendor_cve_counts.cve_count, vendor_cve_counts.kev_count, vendor_cve_counts.product_count)
      IS DISTINCT FROM (EXCLUDED.cve_count, EXCLUDED.kev_count, EXCLUDED.product_count)
  `);
  return result.rowCount ?? 0;
}

export async function refreshProductCounts(db: Executor): Promise<number> {
  const result = await db.execute(sql`
    INSERT INTO product_cve_counts (product_id, cve_count, kev_count, updated_at)
    SELECT p.id, COALESCE(c.cves, 0), COALESCE(c.kevs, 0), now()
    FROM products p
    LEFT JOIN (
      SELECT pid, count(DISTINCT cp.cve_id)::int AS cves, count(DISTINCT k.cve_id)::int AS kevs
      FROM cve_products cp
      CROSS JOIN LATERAL unnest(cp.product_ids) AS pid
      LEFT JOIN known_exploited_vulnerabilities k ON k.cve_id = cp.cve_id
      GROUP BY pid
    ) c ON c.pid = p.id
    ON CONFLICT (product_id) DO UPDATE SET cve_count = EXCLUDED.cve_count, kev_count = EXCLUDED.kev_count, updated_at = now()
    WHERE (product_cve_counts.cve_count, product_cve_counts.kev_count) IS DISTINCT FROM (EXCLUDED.cve_count, EXCLUDED.kev_count)
  `);
  return result.rowCount ?? 0;
}
