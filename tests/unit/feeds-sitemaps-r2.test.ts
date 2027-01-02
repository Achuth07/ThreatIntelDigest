import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useTestDb } from '../helpers/db.js';
import { r2 } from '../helpers/r2.js';
import { publishKev, resetPageDataCache } from '../../server/services/cve-page-data.js';
import type { Sql } from '../../server/services/hub-data.js';
import { getFeed, publishFeeds, readFeed, renderJsonFeed, renderRss } from '../../server/services/public-feeds.js';
import { publishCveSitemaps, publishSitemaps, renderSitemap } from '../../server/services/sitemap.js';
import type { RawSql } from '../../server/services/cve-tier.js';

// Feeds and sitemaps come from R2: readers and crawlers poll them all day, and every database query
// keeps Neon awake.

const handle = useTestDb();
const query: Sql = async (strings, ...values) => (await handle.pg.sql(strings, ...values)).rows as any[];
const raw: RawSql = async (text, params) => (await handle.pg.query(text, params)).rows as any[];
const noDatabase = () => { throw new Error('the database was used'); };

beforeEach(async () => {
  r2.reset();
  resetPageDataCache();
  await handle.pg.exec(`
    CREATE TABLE IF NOT EXISTS indexing_state (key text PRIMARY KEY, value jsonb NOT NULL, updated_at timestamptz NOT NULL DEFAULT now());
    DELETE FROM vendor_stats; DELETE FROM cwe_stats; DELETE FROM product_stats; DELETE FROM indexing_state;
    UPDATE vulnerabilities SET cvss_v3_score = '9.8' WHERE id = 'CVE-2024-0001';
    INSERT INTO vendor_stats (slug, vendor, display_name, cve_count, kev_count, rank) VALUES ('fortinet', 'fortinet', 'Fortinet', 1, 1, 1);
    INSERT INTO cwe_stats (id, cve_count, kev_count, rank, top_vendors) VALUES ('CWE-287', 1, 1, 1, '[]');
    INSERT INTO product_stats (vendor_slug, product_slug, vendor_name, product_name, kev_count, rank) VALUES ('fortinet', 'fortios', 'Fortinet', 'FortiOS', 1, 1);`);
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

describe('feeds from R2', () => {
  it('render exactly what the database gives', async () => {
    await publishFeeds(query);
    for (const slug of ['kev', 'critical-cves'] as const) {
      const stored = (await readFeed(slug))!;
      const live = await getFeed(query, slug);
      expect(live.items.length).toBeGreaterThan(0);
      expect(renderRss(stored)).toBe(renderRss(live));
      expect(renderJsonFeed(stored)).toBe(renderJsonFeed(live));
    }
  });

  it('leave the request to the database when R2 is down or has no copy', async () => {
    expect(await readFeed('kev')).toBeNull();
    r2.failing = true;
    resetPageDataCache();
    expect(await readFeed('kev')).toBeNull();
  });

  it('keep the published copies when a feed comes back empty', async () => {
    await publishFeeds(query);
    const before = r2.pageData.get('feeds/kev.json');
    await handle.pg.exec('BEGIN; DELETE FROM known_exploited_vulnerabilities;');
    try {
      await expect(publishFeeds(query)).rejects.toThrow('kev feed is empty');
    } finally {
      await handle.pg.exec('ROLLBACK');
    }
    expect(r2.pageData.get('feeds/kev.json')).toBe(before);
  });
});

describe('sitemaps from R2', () => {
  it('give the same hub and actor sitemaps as the database, without using it', async () => {
    const live = { hubs: await renderSitemap('hubs', () => handle.db), actors: await renderSitemap('actors', () => handle.db) };
    expect(live.hubs).toContain('<loc>https://www.whatcyber.com/vendors/fortinet</loc>');
    await publishSitemaps(() => handle.db);
    resetPageDataCache();
    expect(await renderSitemap('hubs', noDatabase)).toBe(live.hubs);
    expect(await renderSitemap('actors', noDatabase)).toBe(live.actors);
  });

  it('list KEV entries newest first with the date CISA added them', async () => {
    const item = (cveID: string, dateAdded: string) => ({ cveID, dateAdded, vendorProject: 'V', product: 'P', vulnerabilityName: 'N', shortDescription: '', requiredAction: '' });
    await publishKev([...Array.from({ length: 1000 }, (_, i) => item(`CVE-2020-${10000 + i}`, '2021-11-03')), item('CVE-2026-0001', '2026-12-04')]);
    const xml = (await renderSitemap('kev', noDatabase))!;
    expect(xml.match(/<url>/g)).toHaveLength(1001);
    expect(xml.match(/<loc>.*<\/loc>\n.*<\/lastmod>/)![0]).toBe('<loc>https://www.whatcyber.com/cve/CVE-2026-0001</loc>\n    <lastmod>2026-12-04T00:00:00.000Z</lastmod>');
  });

  it('use the database when R2 is down', async () => {
    r2.failing = true;
    expect(await renderSitemap('kev', () => handle.db)).toContain('/cve/CVE-2024-0001</loc>');
    expect(await renderSitemap('hubs', () => handle.db)).toContain('/cwe/CWE-287</loc>');
  });

  it('list the CVE sitemaps only while tier 2 is on, and ignore files left from before', async () => {
    await publishCveSitemaps(raw);
    expect(await renderSitemap(undefined, noDatabase)).not.toContain('sitemap-cve-');
    expect(await renderSitemap('cve-1', noDatabase)).toBeNull();

    await handle.pg.exec(`
      INSERT INTO indexing_state (key, value) VALUES ('cve_tier2', '{"days": 30}');
      UPDATE vulnerabilities SET published_date = now(), has_r2_backing = true, search_vector = 'CVE-2024-0001 ' || repeat('text ', 20) WHERE id = 'CVE-2024-0001';`);
    expect(await publishCveSitemaps(raw)).toBe(1);
    resetPageDataCache();
    expect(await renderSitemap(undefined, noDatabase)).toContain('sitemap-cve-1.xml');
    expect(await renderSitemap('cve-1', noDatabase)).toContain('/cve/CVE-2024-0001</loc>');
    expect(await renderSitemap('cve-2', noDatabase)).toBeNull();

    await handle.pg.exec('DELETE FROM indexing_state');
    await publishCveSitemaps(raw);
    resetPageDataCache();
    expect(await renderSitemap('cve-1', noDatabase)).toBeNull();
  });
});
