import { beforeEach, describe, expect, it } from 'vitest';
import { useTestDb } from '../helpers/db.js';
import { r2 } from '../helpers/r2.js';
import { ACTOR_ID, ARTICLE_ID } from '../helpers/seed.js';
import { publishKev, resetPageDataCache } from '../../server/services/cve-page-data.js';
import { actorBody, loadActorDetail } from '../../server/services/actor-detail.js';
import type { Sql } from '../../server/services/hub-data.js';
import {
  publishFeedLists, publishLatestCves, publishPages, readActor, readCweHub, readKevPage, readKevReport, readLatestArticles,
  readLatestCves, readProductHub, readRansomwareHub, readSources, readVendorHub, snapshotApiResponse,
} from '../../server/services/page-snapshots.js';

const handle = useTestDb();
// The neon client's shape over the test database.
const query: Sql = async (strings, ...values) => (await handle.pg.sql(strings, ...values)).rows as any[];
const NOW = new Date('2026-12-10T00:00:00Z');

beforeEach(async () => {
  await handle.pg.exec(`
    DELETE FROM vendor_stats; DELETE FROM cwe_stats; DELETE FROM product_stats;
    INSERT INTO vendor_stats (slug, vendor, display_name, cve_count, kev_count, rank) VALUES ('fortinet', 'fortinet', 'Fortinet', 1, 1, 1);
    INSERT INTO cwe_stats (id, cve_count, kev_count, rank, top_vendors) VALUES ('CWE-287', 1, 1, 1, '[]');
    INSERT INTO product_stats (vendor_slug, product_slug, vendor_name, product_name, kev_count, rank) VALUES ('fortinet', 'fortios', 'Fortinet', 'FortiOS', 1, 1);`);
  resetPageDataCache();
  expect((await publishPages(query, NOW)).failed).toEqual([]);
  await publishLatestCves(query);
  await publishFeedLists(query);
});

const api = (path: string, params = {}) => snapshotApiResponse(path, 'GET', params);

describe('pages from R2', () => {
  it('match what the database gives', async () => {
    expect(await readVendorHub('fortinet')).toMatchObject({ name: 'Fortinet', recent: [{ id: 'CVE-2024-0001', score: 10 }], products: [{ slug: 'fortios' }] });
    expect(await readCweHub('CWE-287')).toMatchObject({ id: 'CWE-287', recent: [{ id: 'CVE-2024-0001' }] });
    expect(await readProductHub('fortinet', 'fortios')).toMatchObject({ productName: 'FortiOS', vendorHub: { slug: 'fortinet' } });
    expect(await readKevReport('2026-11')).toMatchObject({ month: '2026-11' });
    expect(await readRansomwareHub()).toMatchObject({ kev: { total: 2, known: 1 } });
    expect(await readActor('test-panda')).toEqual(await loadActorDetail(query, 'test-panda'));
  });

  it('find an actor by its old id or in another case', async () => {
    expect((await readActor(ACTOR_ID))?.slug).toBe('test-panda');
    expect((await readActor('Test-Panda'))?.id).toBe(ACTOR_ID);
    expect(await readActor('99999999-9999-4999-8999-999999999999')).toBeNull();
    expect(await loadActorDetail(query, ACTOR_ID)).toEqual(await loadActorDetail(query, 'test-panda'));
  });

  it('keep dates in UTC and give the page its own shape', async () => {
    const actor = (await readActor('test-panda'))!;
    expect(actor.lastUpdated).toBe('2026-05-01T00:00:00.000Z');
    expect(actor.recentArticles.find((a) => a.id === ARTICLE_ID)?.publishedAt).toBe('2024-03-04T08:00:00.000Z');
    expect(actorBody(actor).cves).toContainEqual({ cveId: 'CVE-2024-0001', source: 'attack', confidence: 'high', inKev: true, cvssScore: 10 });
  });

  it('serve the lists the jobs write', async () => {
    expect((await readLatestCves(2)).entries.map((c) => c.id)).toEqual(['CVE-2024-0006', 'CVE-2024-0004']);
    expect((await readLatestArticles(1))[0]).toMatchObject({ title: 'Private feed post', publishedAt: '2024-03-11T08:00:00.000Z' });
    expect((await readSources()).map((s) => s.name)).not.toContain('Inactive Feed');
  });

  it('page the KEV catalog, newest first', async () => {
    const item = (cveID: string, dateAdded: string, vendorProject: string) => ({ cveID, dateAdded, vendorProject, product: 'P', vulnerabilityName: 'N', shortDescription: '', requiredAction: '' });
    await publishKev([item('CVE-2025-1', '2025-02-01', 'Apache'), ...Array.from({ length: 1000 }, (_, i) => item(`CVE-2020-${10000 + i}`, '2021-11-03', 'Microsoft'))]);
    resetPageDataCache();
    const first = await readKevPage(1, 50);
    expect(first).toMatchObject({ total: 1001, totalPages: 21, topVendors: [{ vendor: 'Microsoft', count: 1000 }, { vendor: 'Apache', count: 1 }] });
    expect(first.entries[0].cveId).toBe('CVE-2025-1');
    expect((await readKevPage(21, 50)).entries).toHaveLength(1);
  });

  it('say a page does not exist without the database, but throw when storage cannot answer', async () => {
    expect(await readVendorHub('nobody')).toBeNull();
    r2.pageData.delete('pages/vendor/fortinet.json');
    resetPageDataCache();
    await expect(readVendorHub('fortinet')).rejects.toThrow('has not been published');
    r2.failing = true;
    resetPageDataCache();
    await expect(readVendorHub('nobody')).rejects.toThrow('R2 is down');
  });
});

describe('API requests from R2', () => {
  it('answer for the pages, with 404 for unknown ones', async () => {
    expect(await api('/api/hubs/vendors/Fortinet')).toMatchObject({ status: 200, body: { slug: 'fortinet' } });
    expect(await api('/api/hubs/cwe/cwe-287')).toMatchObject({ status: 200 });
    expect(await api('/api/hubs/products/fortinet/fortios')).toMatchObject({ status: 200 });
    expect(await api('/api/hubs/vendors/nobody')).toMatchObject({ status: 404 });
    expect(await api('/api/threat-groups/test-panda/')).toMatchObject({ status: 200, body: { id: ACTOR_ID, profile: null } });
    expect(await api('/api/threat-groups/nobody')).toMatchObject({ status: 404 });
  });

  it('list the actors without the directory-only snippet', async () => {
    const body = (await api('/api/threat-groups/', { page: '1', limit: '1' }))?.body as any;
    expect(body).toMatchObject({ data: [{ slug: 'apt29' }], pagination: { page: 1, limit: 1, total: 2, totalPages: 2 } });
    expect(body.data[0]).not.toHaveProperty('snippet');
  });

  it('leave searches, unknown months, other methods and failures to the database', async () => {
    expect(await api('/api/threat-groups', { search: 'apt' })).toBeNull();
    expect(await api('/api/hubs/kev-report/2031-01')).toBeNull();
    expect(await api('/api/hubs/vendors')).toBeNull();
    expect(await snapshotApiResponse('/api/hubs/vendors/fortinet', 'POST')).toBeNull();
    r2.failing = true;
    resetPageDataCache();
    expect(await api('/api/hubs/vendors/fortinet')).toBeNull();
  });
});
