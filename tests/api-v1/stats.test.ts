import { readFileSync } from 'node:fs';
import path from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { useTestDb } from '../helpers/db.js';
import { apiKey, call } from '../helpers/request.js';
import { expectContract } from '../helpers/contract.js';
import { refreshCweCounts } from '../../server/services/catalog-counts.js';
import { parseCweXml, upsertCatalog } from '../../server/services/cwe-catalog.js';
import { clearStatsCache, getTopCwes } from '../../server/services/stats.js';

// CWE data comes from the same mini catalog as the weakness tests. Seed CVEs: 2024-0001 CWE-287
// (in KEV), 0002 CWE-78, 0003 CWE-89, 2023-0005 CWE-79; CVE-2024-0004 is given NVD-CWE-noinfo and
// the grouping CWE-264, which must stay out of the top list. Seed articles name Government and
// Energy as targets. Malware rows (all in December 2026):
//   Alpha (Malware): 10th 5, 11th 3    Beta (Malware): 11th 2, 12th 7    Gamma (Loader): 12th 4

const testDb = useTestDb();
let key: string;

beforeAll(async () => {
  clearStatsCache();
  await upsertCatalog(testDb.db, parseCweXml(readFileSync(path.resolve(__dirname, '../fixtures/cwe-mini.xml'), 'utf8')));
  await testDb.pg.exec(`
    UPDATE vulnerabilities SET weaknesses = ARRAY['NVD-CWE-noinfo', 'CWE-264'] WHERE id = 'CVE-2024-0004';
    INSERT INTO malware_daily_stats (date, family_name, sample_count, malware_type) VALUES
      ('2026-12-10', 'Alpha', 5, 'Malware'), ('2026-12-11', 'Alpha', 3, 'Malware'),
      ('2026-12-11', 'Beta', 2, 'Malware'), ('2026-12-12', 'Beta', 7, 'Malware'),
      ('2026-12-12', 'Gamma', 4, 'Loader');
  `);
  await refreshCweCounts(testDb.db);
  key = await apiKey(['stats:read']);
});

async function get(path: string, contractPath: string) {
  const res = await call(`/v1${path}`, { key });
  return { res, body: await expectContract(res, 'GET', contractPath) };
}

describe('GET /v1/stats/top-cwes', () => {
  it('lists weaknesses by CVE count and leaves out NVD placeholders and groupings', async () => {
    const { res, body } = await get('/stats/top-cwes', '/stats/top-cwes');
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('private, max-age=600');
    expect(body.results.map((r: any) => r.cwe_id)).toEqual(['CWE-287', 'CWE-79']);
    expect(body.results[0]).toMatchObject({ cwe_id: 'CWE-287', cve_count: 1, kev_count: 1, kev_ratio: 1 });
    expect(body.results[1]).toMatchObject({ cwe_id: 'CWE-79', cve_count: 1, kev_count: 0, kev_ratio: 0 });
  });

  it('is the list the dashboard shows', async () => {
    const { body } = await get('/stats/top-cwes', '/stats/top-cwes');
    const dashboard = await getTopCwes(testDb.db);
    expect(body.results.map((r: any) => [r.cwe_id, r.name, r.cve_count, r.kev_count]))
      .toEqual(dashboard.map(r => [r.cweId, r.name, r.cveCount, r.kevCount]));
  });

  it('needs stats:read', async () => {
    expect((await call('/v1/stats/top-cwes', { key: await apiKey(['catalog:read']) })).status).toBe(403);
    expect((await call('/v1/stats/top-cwes')).status).toBe(401);
  });
});

describe('GET /v1/stats/industries', () => {
  it('counts the industries named in articles', async () => {
    const { res, body } = await get('/stats/industries', '/stats/industries');
    expect(res.status).toBe(200);
    expect(body.results).toEqual([{ name: 'Energy', articles: 1 }, { name: 'Government', articles: 1 }]);
  });
});

describe('GET /v1/malware/families', () => {
  const names = (body: any) => body.results.map((r: any) => r.family);

  it('lists families with totals and first and last day, and credits MalwareBazaar', async () => {
    const { res, body } = await get('/malware/families', '/malware/families');
    expect(res.status).toBe(200);
    expect(names(body)).toEqual(['Beta', 'Alpha', 'Gamma']);
    expect(body.count).toBe(3);
    expect(body.results[1]).toEqual({ family: 'Alpha', type: 'Malware', total_samples: 8, first_seen: '2026-12-10', last_seen: '2026-12-11' });
    expect(body.source).toEqual({ name: 'MalwareBazaar', provider: 'abuse.ch', url: 'https://bazaar.abuse.ch/' });
  });

  it.each([
    ['search=ALP', ['Alpha']],
    ['type=loader', ['Gamma']],
    ['sort=family', ['Alpha', 'Beta', 'Gamma']],
    ['sort=-family', ['Gamma', 'Beta', 'Alpha']],
    ['sort=-last_seen', ['Beta', 'Gamma', 'Alpha']],
    ['sort=-first_seen', ['Gamma', 'Beta', 'Alpha']],
    ['search=nothing', []],
  ] as [string, string[]][])('handles %s', async (query, expected) => {
    const { body } = await get(`/malware/families?${query}`, '/malware/families');
    expect(names(body)).toEqual(expected);
  });

  it('pages with a working next link', async () => {
    const { body } = await get('/malware/families?page_size=2', '/malware/families');
    expect(names(body)).toEqual(['Beta', 'Alpha']);
    expect(body.next).toBe('http://localhost/v1/malware/families?page_size=2&page=2');
    expect(names((await get('/malware/families?page_size=2&page=2', '/malware/families')).body)).toEqual(['Gamma']);
  });

  it('rejects bad parameters and needs stats:read', async () => {
    expect((await get('/malware/families?sort=popular', '/malware/families')).res.status).toBe(400);
    expect((await call('/v1/malware/families', { key: await apiKey(['catalog:read']) })).status).toBe(403);
  });
});

describe('GET /v1/malware/daily', () => {
  it('gives one family per day, oldest first', async () => {
    const { body } = await get('/malware/daily?family=alpha&from=2026-12-09&to=2026-12-12', '/malware/daily');
    expect(body).toEqual({
      family: 'alpha', type: null, from: '2026-12-09', to: '2026-12-12',
      results: [{ date: '2026-12-10', samples: 5 }, { date: '2026-12-11', samples: 3 }],
      source: { name: 'MalwareBazaar', provider: 'abuse.ch', url: 'https://bazaar.abuse.ch/' },
    });
  });

  it('adds every family together when none is named, and filters by type', async () => {
    const all = await get('/malware/daily?from=2026-12-10&to=2026-12-12', '/malware/daily');
    expect(all.body.family).toBeNull();
    expect(all.body.results).toEqual([{ date: '2026-12-10', samples: 5 }, { date: '2026-12-11', samples: 5 }, { date: '2026-12-12', samples: 11 }]);
    const loaders = await get('/malware/daily?type=Loader&from=2026-12-10&to=2026-12-12', '/malware/daily');
    expect(loaders.body.results).toEqual([{ date: '2026-12-12', samples: 4 }]);
  });

  it('defaults to the last 30 days', async () => {
    const { body } = await get('/malware/daily?to=2026-12-12', '/malware/daily');
    expect(body.from).toBe('2026-11-13');
    expect(body.results).toHaveLength(3);
  });

  it('limits the range to 366 days', async () => {
    expect((await get('/malware/daily?from=2025-12-12&to=2026-12-12', '/malware/daily')).res.status).toBe(200);
    const tooLong = await get('/malware/daily?from=2025-12-11&to=2026-12-12', '/malware/daily');
    expect(tooLong.res.status).toBe(400);
    expect(tooLong.body.error.details.fields[0].field).toBe('from');
  });

  it('rejects reversed ranges, bad dates and keys without stats:read', async () => {
    expect((await get('/malware/daily?from=2026-12-12&to=2026-12-10', '/malware/daily')).res.status).toBe(400);
    expect((await get('/malware/daily?from=12-12-2026', '/malware/daily')).res.status).toBe(400);
    expect((await get('/malware/daily?from=2026-02-31', '/malware/daily')).res.status).toBe(400);
    expect((await call('/v1/malware/daily', { key: await apiKey(['catalog:read']) })).status).toBe(403);
  });
});
