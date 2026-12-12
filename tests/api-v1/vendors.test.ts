import { beforeAll, describe, expect, it } from 'vitest';
import { useTestDb } from '../helpers/db.js';
import { apiKey, call } from '../helpers/request.js';
import { expectContract } from '../helpers/contract.js';
import { refreshProductCounts, refreshVendorCounts } from '../../server/services/catalog-counts.js';

// Seed (tests/helpers/seed.ts): fortinet/fortios has CVE-2024-0001 (in KEV); apache/http_server has
// CVE-2024-0002 and CVE-2024-0003; nagios/nagios_xi has CVE-2023-0005. CVE-2025-9999 is in KEV
// for Apache but not in the CVE table, so it counts nowhere. Added here: apache/tomcat with no CVEs
// and a site page for apache.

const testDb = useTestDb();
let key: string;
let firstRefresh: { vendors: number; products: number };

beforeAll(async () => {
  await testDb.pg.exec(`
    INSERT INTO products (id, vendor_id, slug, display_name) VALUES (4, 2, 'tomcat', 'Tomcat');
    INSERT INTO vendor_stats (slug, vendor, display_name, cve_count, kev_count, rank) VALUES ('apache', 'apache', 'Apache', 2, 0, 1);
  `);
  firstRefresh = { vendors: await refreshVendorCounts(testDb.db), products: await refreshProductCounts(testDb.db) };
  key = await apiKey(['catalog:read']);
});

async function get(path: string, contractPath: string) {
  const res = await call(`/v1${path}`, { key });
  return { res, body: await expectContract(res, 'GET', contractPath) };
}
const names = (body: any) => body.results.map((r: any) => r.name ?? r.cve_id);

describe('count rollups', () => {
  it('fill every vendor and product, then rewrite nothing when unchanged', async () => {
    expect(firstRefresh).toEqual({ vendors: 3, products: 4 });
    expect(await refreshVendorCounts(testDb.db)).toBe(0);
    expect(await refreshProductCounts(testDb.db)).toBe(0);
  });

  it('pick up a change on the next refresh', async () => {
    await testDb.pg.exec(`UPDATE vulnerabilities SET vendors = '["apache","nagios"]' WHERE id = 'CVE-2024-0002'`);
    try {
      expect(await refreshVendorCounts(testDb.db)).toBe(1);
      const { body } = await get('/vendors/nagios', '/vendors/{name}');
      expect(body.cve_count).toBe(2);
    } finally {
      await testDb.pg.exec(`UPDATE vulnerabilities SET vendors = '["apache"]' WHERE id = 'CVE-2024-0002'`);
      await refreshVendorCounts(testDb.db);
    }
  });
});

describe('GET /v1/vendors', () => {
  it('lists vendors by name with rolled-up counts and links', async () => {
    const { res, body } = await get('/vendors', '/vendors');
    expect(res.status).toBe(200);
    expect(names(body)).toEqual(['apache', 'fortinet', 'nagios']);
    expect(body.count).toBe(3);
    expect(body.results[0]).toEqual({
      name: 'apache', display_name: 'Apache', cve_count: 2, kev_count: 0, product_count: 2,
      links: { cves: 'https://api.whatcyber.com/v1/vendors/apache/cves', products: 'https://api.whatcyber.com/v1/vendors/apache/products', whatcyber: 'https://www.whatcyber.com/vendors/apache' },
    });
    expect(body.results[1]).toMatchObject({ name: 'fortinet', cve_count: 1, kev_count: 1, product_count: 1, links: { whatcyber: null } });
  });

  it.each([
    ['search=fort', ['fortinet']],
    ['search=FORT', ['fortinet']],
    ['search=Nag', ['nagios']],
    ['search=pache', []],
    ['search=%25', []],
    ['sort=-name', ['nagios', 'fortinet', 'apache']],
    ['sort=-cve_count', ['apache', 'fortinet', 'nagios']],
    ['sort=-kev_count', ['fortinet', 'apache', 'nagios']],
  ])('handles %s', async (query, expected) => {
    const { body } = await get(`/vendors?${query}`, '/vendors');
    expect(names(body)).toEqual(expected);
  });

  it('rejects bad parameters and needs catalog:read', async () => {
    expect((await get('/vendors?sort=popular', '/vendors')).res.status).toBe(400);
    expect((await call('/v1/vendors', { key: await apiKey(['kev:read']) })).status).toBe(403);
  });
});

describe('GET /v1/vendors/{name}', () => {
  it('matches the name case-insensitively and 404s unknown vendors', async () => {
    expect((await get('/vendors/APACHE', '/vendors/{name}')).body.name).toBe('apache');
    const missing = await get('/vendors/nobody', '/vendors/{name}');
    expect(missing.res.status).toBe(404);
    expect(missing.body.error.code).toBe('not_found');
  });
});

describe('GET /v1/vendors/{name}/cves', () => {
  it('returns the same items as GET /cves?vendor=', async () => {
    const viaVendor = await get('/vendors/Apache/cves', '/vendors/{name}/cves');
    const viaCves = await get('/cves?vendor=apache', '/cves');
    expect(names(viaVendor.body)).toEqual(['CVE-2024-0003', 'CVE-2024-0002']);
    expect(viaVendor.body.results).toEqual(viaCves.body.results);
    expect(viaVendor.body.count).toBe(viaCves.body.count);
  });

  it('takes the other /cves filters, but the vendor comes from the path', async () => {
    expect(names((await get('/vendors/apache/cves?sort=-cvss', '/vendors/{name}/cves')).body)).toEqual(['CVE-2024-0002', 'CVE-2024-0003']);
    expect(names((await get('/vendors/apache/cves?product=http_server&severity=high', '/vendors/{name}/cves')).body)).toEqual(['CVE-2024-0003']);
    expect(names((await get('/vendors/apache/cves?vendor=fortinet', '/vendors/{name}/cves')).body)).toEqual(['CVE-2024-0003', 'CVE-2024-0002']);
  });

  it('pages with links that stay on the vendor route', async () => {
    const { body } = await get('/vendors/apache/cves?page_size=1&vendor=fortinet', '/vendors/{name}/cves');
    expect(body.next).toBe('http://localhost/v1/vendors/apache/cves?page_size=1&page=2');
  });

  it('404s an unknown vendor and 400s bad filters', async () => {
    expect((await get('/vendors/nobody/cves', '/vendors/{name}/cves')).res.status).toBe(404);
    expect((await get('/vendors/apache/cves?severity=extreme', '/vendors/{name}/cves')).res.status).toBe(400);
  });
});

describe('products', () => {
  it("lists a vendor's products with counts", async () => {
    const { body } = await get('/vendors/apache/products', '/vendors/{name}/products');
    expect(body.count).toBe(2);
    expect(body.results).toEqual([
      { name: 'http_server', display_name: 'HTTP Server', vendor: 'apache', vendor_display_name: 'Apache', cve_count: 2, kev_count: 0,
        links: { cves: 'https://api.whatcyber.com/v1/vendors/apache/products/http_server/cves', vendor: 'https://api.whatcyber.com/v1/vendors/apache' } },
      { name: 'tomcat', display_name: 'Tomcat', vendor: 'apache', vendor_display_name: 'Apache', cve_count: 0, kev_count: 0,
        links: { cves: 'https://api.whatcyber.com/v1/vendors/apache/products/tomcat/cves', vendor: 'https://api.whatcyber.com/v1/vendors/apache' } },
    ]);
  });

  it('searches and sorts products', async () => {
    expect(names((await get('/vendors/apache/products?search=tom', '/vendors/{name}/products')).body)).toEqual(['tomcat']);
    expect(names((await get('/vendors/apache/products?search=HTTP', '/vendors/{name}/products')).body)).toEqual(['http_server']);
    expect(names((await get('/vendors/apache/products?sort=-cve_count', '/vendors/{name}/products')).body)).toEqual(['http_server', 'tomcat']);
  });

  it('gets one product, case-insensitively', async () => {
    const { res, body } = await get('/vendors/FORTINET/products/FortiOS', '/vendors/{name}/products/{product}');
    expect(res.status).toBe(200);
    expect(body).toMatchObject({ name: 'fortios', vendor: 'fortinet', cve_count: 1, kev_count: 1 });
  });

  it("lists a product's CVEs like GET /cves?product=vendor:product", async () => {
    const viaProduct = await get('/vendors/apache/products/http_server/cves', '/vendors/{name}/products/{product}/cves');
    const viaCves = await get('/cves?product=apache:http_server', '/cves');
    expect(viaProduct.body.results).toEqual(viaCves.body.results);
    expect(names((await get('/vendors/apache/products/tomcat/cves', '/vendors/{name}/products/{product}/cves')).body)).toEqual([]);
  });

  it('404s unknown vendors and products on every product route', async () => {
    expect((await get('/vendors/nobody/products', '/vendors/{name}/products')).res.status).toBe(404);
    expect((await get('/vendors/apache/products/fortios', '/vendors/{name}/products/{product}')).res.status).toBe(404);
    expect((await get('/vendors/apache/products/nothing/cves', '/vendors/{name}/products/{product}/cves')).res.status).toBe(404);
  });
});
