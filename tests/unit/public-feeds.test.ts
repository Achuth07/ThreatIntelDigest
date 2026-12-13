import { describe, expect, it, vi } from 'vitest';
import { useTestDb } from '../helpers/db.js';
import {
  FEED_ATTRIBUTION, FEED_LIMITS, checkFeedRateLimit, getCriticalCveFeed, getKevFeed, parseFeedPath, renderJsonFeed, renderRss, type Feed,
} from '../../server/services/public-feeds.js';
import { isExemptFromSiteLimit } from '../../server/services/site-rate-limit.js';

// Public RSS and JSON feeds (WHA-31).

const testDb = useTestDb();

// The neon tagged-template client, backed by the in-memory test database.
const query = (strings: TemplateStringsArray, ...values: any[]) =>
  testDb.pg.query(strings.reduce((text, part, i) => text + part + (i < values.length ? `$${i + 1}` : ''), ''), values).then(r => r.rows);

const sample: Feed = {
  slug: 'kev',
  title: 'T & <T>',
  description: 'd',
  homeUrl: 'https://www.whatcyber.com/cisa-kev',
  items: [
    { url: 'https://www.whatcyber.com/cve/CVE-2024-1', title: 'A "quoted" <b>title</b> \u0007', summary: 'x & y', published: new Date('2026-01-02T00:00:00Z'), tags: ['Acme & Co'], data: { cve: 'CVE-2024-1' } },
    { url: 'https://www.whatcyber.com/cve/CVE-2024-2', title: 'second', summary: 's', published: new Date('2026-01-05T00:00:00Z'), tags: [], data: {} },
  ],
};

describe('feed data', () => {
  it('lists KEV entries newest first, with due date and ransomware flag', async () => {
    const feed = await getKevFeed(query);
    expect(feed.items.map(i => i.data.cve)).toEqual(['CVE-2025-9999', 'CVE-2024-0001']);
    const fortinet = feed.items.find(i => i.data.cve === 'CVE-2024-0001')!;
    expect(fortinet.url).toBe('https://www.whatcyber.com/cve/CVE-2024-0001');
    expect(fortinet.data).toMatchObject({ vendor: 'Fortinet', due_date: '2024-03-26', known_ransomware_use: true, date_added: '2024-03-05' });
    expect(fortinet.summary).toContain('Known to be used in ransomware campaigns.');
    expect(fortinet.tags).toContain('ransomware');
    expect(feed.items.find(i => i.data.cve === 'CVE-2025-9999')!.tags).not.toContain('ransomware');
  });

  it('does not repeat the vendor when the product name already starts with it', async () => {
    await testDb.pg.exec(`INSERT INTO known_exploited_vulnerabilities (cve_id, vendor_project, product, vulnerability_name, date_added, short_description, required_action, due_date, known_ransomware_campaign_use, notes)
      VALUES ('CVE-2026-0002', 'Vite', 'Vite', 'Vite Escaping Vulnerability', '2026-01-02', 'x', 'y', '2026-01-20', 'Unknown', '')`);
    try {
      const item = (await getKevFeed(query)).items.find(i => i.data.cve === 'CVE-2026-0002')!;
      expect(item.title).toBe('CVE-2026-0002: Vite');
      expect(item.summary.startsWith('Vite: Vite Escaping Vulnerability.')).toBe(true);
    } finally {
      await testDb.pg.exec(`DELETE FROM known_exploited_vulnerabilities WHERE cve_id = 'CVE-2026-0002'`);
    }
  });

  it('lists only CVSS 9.0 and above, newest first', async () => {
    const feed = await getCriticalCveFeed(query);
    expect(feed.items.length).toBeGreaterThan(0);
    for (const item of feed.items) expect(item.data.cvss_v3 as number).toBeGreaterThanOrEqual(9);
    const dates = feed.items.map(i => i.published.getTime());
    expect(dates).toEqual([...dates].sort((a, b) => b - a));
  });

  it('names the affected vendors from the catalog, falls back to the CVE\'s own list, and works with none', async () => {
    await testDb.pg.exec(`UPDATE vulnerabilities SET cvss_v3_score = '9.8' WHERE id IN ('CVE-2024-0001', 'CVE-2023-0005')`);
    await testDb.pg.exec(`DELETE FROM cve_products WHERE cve_id = 'CVE-2023-0005'`);
    await testDb.pg.exec(`UPDATE vulnerabilities SET vendors = '["Legacy Vendor"]' WHERE id = 'CVE-2024-0001'`); // the catalog wins over this
    const items = (await getCriticalCveFeed(query)).items;
    const withVendor = items.find(i => i.data.cve === 'CVE-2024-0001')!;
    expect(withVendor.data.vendors).toEqual(['Fortinet']);
    expect(withVendor.title).toBe('CVE-2024-0001 (CVSS 9.8): Fortinet');
    expect(withVendor.summary).toContain('Affected vendors: Fortinet.');
    expect(withVendor.data.in_kev).toBe(true);
    const fallback = items.find(i => i.data.cve === 'CVE-2023-0005')!;
    expect(fallback.data.vendors).toEqual(['nagios']);
    await testDb.pg.exec(`UPDATE vulnerabilities SET vendors = '[]' WHERE id = 'CVE-2023-0005'`);
    const without = (await getCriticalCveFeed(query)).items.find(i => i.data.cve === 'CVE-2023-0005')!;
    expect(without.data.vendors).toEqual([]);
    expect(without.title).toBe('CVE-2023-0005 (CVSS 9.8)');
    expect(without.summary).toContain('CVSS v3 9.8, critical.');
  });

  it('describes a critical CVE from its search text, which matters when it has no vendor yet', async () => {
    await testDb.pg.exec(`UPDATE vulnerabilities SET cvss_v3_score = '9.8', vendors = '[]',
      search_vector = 'CVE-2024-0002 A crafted request lets an attacker run code.' WHERE id = 'CVE-2024-0002'`);
    const item = (await getCriticalCveFeed(query)).items.find(i => i.data.cve === 'CVE-2024-0002')!;
    expect(item.data.description).toBe('A crafted request lets an attacker run code.');
    expect(item.summary.startsWith('A crafted request lets an attacker run code. CVSS v3 9.8, critical.')).toBe(true);
  });

  it('respects the item limit', async () => {
    expect((await getKevFeed(query, 1)).items).toHaveLength(1);
  });
});

describe('feed rendering', () => {
  it('writes well-formed RSS with escaped text and the attribution', () => {
    const xml = renderRss(sample);
    expect(xml.startsWith('<?xml version="1.0" encoding="UTF-8"?>')).toBe(true);
    expect(xml).toContain('<title>T &amp; &lt;T&gt;</title>');
    expect(xml).toContain('A &quot;quoted&quot; &lt;b&gt;title&lt;/b&gt; </title>'); // control character dropped
    expect(xml).toContain('<category>Acme &amp; Co</category>');
    expect(xml).toContain('<atom:link href="https://www.whatcyber.com/feeds/kev.xml" rel="self" type="application/rss+xml" />');
    expect(xml).toContain(`<copyright>${FEED_ATTRIBUTION.replace(/&/g, '&amp;')}</copyright>`);
    expect(xml).not.toMatch(/[\u0000-\u0008]/);
    expect((xml.match(/<item>/g) ?? []).length).toBe(2);
  });

  it('uses the newest item as the build date, so unchanged data gives an identical document', () => {
    expect(renderRss(sample)).toContain('<lastBuildDate>Mon, 05 Jan 2026 00:00:00 GMT</lastBuildDate>');
    expect(renderRss(sample)).toBe(renderRss({ ...sample, items: sample.items.map(i => ({ ...i })) }));
  });

  it('writes JSON Feed 1.1 with our fields under _whatcyber', () => {
    const json = JSON.parse(renderJsonFeed(sample));
    expect(json.version).toBe('https://jsonfeed.org/version/1.1');
    expect(json.feed_url).toBe('https://www.whatcyber.com/feeds/kev.json');
    expect(json._whatcyber.attribution).toBe(FEED_ATTRIBUTION);
    expect(json.items[0]).toMatchObject({ id: sample.items[0].url, date_published: '2026-01-02T00:00:00.000Z', _whatcyber: { cve: 'CVE-2024-1' } });
  });

  it('renders an empty feed', () => {
    const empty = { ...sample, items: [] };
    expect(renderRss(empty)).toContain('</channel>');
    expect(JSON.parse(renderJsonFeed(empty)).items).toEqual([]);
  });
});

describe('feed paths', () => {
  it('accepts the four feed files and nothing else', () => {
    expect(parseFeedPath('/feeds/kev.xml')).toEqual({ slug: 'kev', format: 'xml' });
    expect(parseFeedPath('/feeds/critical-cves.json')).toEqual({ slug: 'critical-cves', format: 'json' });
    for (const bad of ['/feeds/kev', '/feeds/other.xml', '/feeds/kev.xml/x', '/feeds/../x.xml', '/feeds/kev.txt']) expect(parseFeedPath(bad)).toBeNull();
  });

  it('is exempt from the site-wide limit, which would otherwise count readers twice', () => {
    expect(isExemptFromSiteLimit('/feeds/kev.xml', 'GET')).toBe(true);
  });
});

describe('feed rate limit', () => {
  it('blocks an IP over the per-minute limit, with a Retry-After, and leaves others alone', async () => {
    const perMinute = FEED_LIMITS[0].max;
    for (let i = 0; i < perMinute; i++) expect((await checkFeedRateLimit(testDb.db, '203.0.113.50')).blocked).toBe(false);
    const over = await checkFeedRateLimit(testDb.db, '203.0.113.50');
    expect(over.blocked).toBe(true);
    if (over.blocked) expect(over.retryAfter).toBeGreaterThan(0);
    expect((await checkFeedRateLimit(testDb.db, '203.0.113.51')).blocked).toBe(false);
  });

  it('counts under its own bucket names and never stores the address', async () => {
    await checkFeedRateLimit(testDb.db, '198.51.100.77');
    const { rows } = await testDb.pg.query<{ bucket: string }>(`SELECT bucket FROM api_rate_limits`);
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every(r => r.bucket.startsWith('feed-ip-'))).toBe(true);
    expect(rows.some(r => r.bucket.includes('198.51.100.77'))).toBe(false);
  });

  it('lets requests through when the counters cannot be read', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      expect((await checkFeedRateLimit(() => { throw new Error('no database'); }, '203.0.113.9')).blocked).toBe(false);
      expect(logged).toHaveBeenCalled();
    } finally {
      logged.mockRestore();
    }
  });
});
