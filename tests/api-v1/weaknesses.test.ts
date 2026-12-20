import { readFileSync } from 'node:fs';
import path from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { useTestDb } from '../helpers/db.js';
import { apiKey, call } from '../helpers/request.js';
import { expectContract } from '../helpers/contract.js';
import { findUnresolvedCwes, refreshCweCounts } from '../../server/services/catalog-counts.js';
import { parseCweXml, upsertCatalog } from '../../server/services/cwe-catalog.js';

// The catalog comes from tests/fixtures/cwe-mini.xml through the real importer: CWE-74, 79, 287,
// 707, 320 (deprecated), 264 (obsolete grouping) and the two NVD placeholders. Seed CVEs
// (tests/helpers/seed.ts): CVE-2024-0001 CWE-287 listed twice, in KEV; 0002 CWE-78; 0003 CWE-89;
// 2023-0005 CWE-79. CWE-78 and CWE-89 are not in the fixture, so they are the unresolved ones.
// Added here: CVE-2024-0004 gets NVD-CWE-noinfo, and a site page for CWE-79.

const testDb = useTestDb();
let key: string;
let imported: number;

beforeAll(async () => {
  imported = await upsertCatalog(testDb.db, parseCweXml(readFileSync(path.resolve(__dirname, '../fixtures/cwe-mini.xml'), 'utf8')));
  await testDb.pg.exec(`
    UPDATE vulnerabilities SET weaknesses = ARRAY['NVD-CWE-noinfo'] WHERE id = 'CVE-2024-0004';
    INSERT INTO cwe_stats (id, cve_count, kev_count, rank) VALUES ('CWE-79', 1, 0, 1);
  `);
  await refreshCweCounts(testDb.db);
  key = await apiKey(['catalog:read']);
});

async function get(path: string, contractPath: string) {
  const res = await call(`/v1${path}`, { key });
  return { res, body: await expectContract(res, 'GET', contractPath) };
}
const ids = (body: any) => body.results.map((r: any) => r.id ?? r.cve_id);

describe('catalog import and count rollup', () => {
  it('writes every entry, then nothing when run again', async () => {
    expect(imported).toBe(8);
    expect(await upsertCatalog(testDb.db, parseCweXml(readFileSync(path.resolve(__dirname, '../fixtures/cwe-mini.xml'), 'utf8')))).toBe(0);
  });

  it('keeps the group an older ingest chose for a row that already existed', async () => {
    await testDb.pg.exec(`UPDATE cwe_categories SET category = 'Chosen by hand' WHERE id = 'CWE-79'`);
    await upsertCatalog(testDb.db, parseCweXml(readFileSync(path.resolve(__dirname, '../fixtures/cwe-mini.xml'), 'utf8')));
    const { rows } = await testDb.pg.query<{ category: string }>(`SELECT category FROM cwe_categories WHERE id = 'CWE-79'`);
    expect(rows[0].category).toBe('Chosen by hand');
  });

  it('refreshes counts with no writes when nothing changed', async () => {
    expect(await refreshCweCounts(testDb.db)).toBe(0);
  });

  it('reports CWE ids on stored CVEs that the catalog cannot resolve', async () => {
    expect(await findUnresolvedCwes(testDb.db)).toEqual([{ id: 'CWE-78', cve_count: 1 }, { id: 'CWE-89', cve_count: 1 }]);
  });
});

describe('GET /v1/weaknesses', () => {
  it('lists the catalog in CWE order with the NVD placeholders last', async () => {
    const { res, body } = await get('/weaknesses', '/weaknesses');
    expect(res.status).toBe(200);
    expect(ids(body)).toEqual(['CWE-74', 'CWE-79', 'CWE-264', 'CWE-287', 'CWE-320', 'CWE-707', 'NVD-CWE-noinfo', 'NVD-CWE-Other']);
    expect(body.count).toBe(8);
    expect(body.results[1]).toEqual({
      id: 'CWE-79',
      name: "Improper Neutralization of Input During Web Page Generation ('Cross-site Scripting')",
      description: 'The product does not neutralize or incorrectly neutralizes user-controllable input before it is placed in output that is used as a web page.',
      kind: 'weakness', abstraction: 'Base', status: 'Stable', parents: ['CWE-74'], cve_count: 1, kev_count: 0,
      links: {
        cves: 'https://api.whatcyber.com/v1/weaknesses/CWE-79/cves',
        mitre: 'https://cwe.mitre.org/data/definitions/79.html',
        whatcyber: 'https://www.whatcyber.com/cwe/CWE-79',
      },
    });
  });

  it.each([
    ['search=79', ['CWE-79']],
    ['search=CWE-287', ['CWE-287']],
    ['search=cwe-287', ['CWE-287']],
    ['search=authentication', ['CWE-287']],
    ['search=NEUTRALIZATION', ['CWE-74', 'CWE-79', 'CWE-707']],
    ['search=NVD-CWE-noinfo', ['NVD-CWE-noinfo']],
    ['search=insufficient', ['NVD-CWE-noinfo']],
    ['search=%25', []],
    ['kind=grouping', ['CWE-264']],
    ['kind=nvd', ['NVD-CWE-noinfo', 'NVD-CWE-Other']],
    ['sort=-id', ['CWE-707', 'CWE-320', 'CWE-287', 'CWE-264', 'CWE-79', 'CWE-74', 'NVD-CWE-Other', 'NVD-CWE-noinfo']],
    ['sort=name&kind=weakness', ['CWE-287', 'CWE-707', 'CWE-79', 'CWE-74', 'CWE-320']],
    ['sort=-cve_count&page_size=3', ['CWE-79', 'CWE-287', 'NVD-CWE-noinfo']],
    ['sort=-kev_count&page_size=1', ['CWE-287']],
  ] as [string, string[]][])('handles %s', async (query, expected) => {
    const { body } = await get(`/weaknesses?${query}`, '/weaknesses');
    expect(ids(body)).toEqual(expected);
  });

  it('pages with working next links', async () => {
    const { body } = await get('/weaknesses?page_size=3', '/weaknesses');
    expect(ids(body)).toEqual(['CWE-74', 'CWE-79', 'CWE-264']);
    expect(body.count).toBe(8);
    expect(body.next).toBe('http://localhost/v1/weaknesses?page_size=3&page=2');
  });

  it('rejects bad parameters and needs catalog:read', async () => {
    expect((await get('/weaknesses?sort=popular', '/weaknesses')).res.status).toBe(400);
    expect((await get('/weaknesses?kind=category', '/weaknesses')).res.status).toBe(400);
    expect((await call('/v1/weaknesses', { key: await apiKey(['kev:read']) })).status).toBe(403);
  });
});

describe('GET /v1/weaknesses/{cwe_id}', () => {
  it.each(['CWE-287', 'cwe-287', '287', '0287'])('finds CWE-287 as %s, with cve_count and kev_count from the rollup', async id => {
    const { res, body } = await get(`/weaknesses/${id}`, '/weaknesses/{cwe_id}');
    expect(res.status).toBe(200);
    // CVE-2024-0001 lists CWE-287 twice and counts once.
    expect(body).toMatchObject({ id: 'CWE-287', abstraction: 'Class', status: 'Draft', cve_count: 1, kev_count: 1, links: { whatcyber: null } });
  });

  it('returns deprecated entries and the NVD placeholders', async () => {
    expect((await get('/weaknesses/CWE-264', '/weaknesses/{cwe_id}')).body).toMatchObject({ kind: 'grouping', status: 'Obsolete', links: { mitre: 'https://cwe.mitre.org/data/definitions/264.html' } });
    expect((await get('/weaknesses/nvd-cwe-noinfo', '/weaknesses/{cwe_id}')).body).toMatchObject({ id: 'NVD-CWE-noinfo', kind: 'nvd', cve_count: 1, links: { mitre: null } });
  });

  it('404s ids the catalog does not hold, and text that is not an id', async () => {
    for (const id of ['CWE-78', 'CWE-99999', 'XSS']) {
      const { res, body } = await get(`/weaknesses/${id}`, '/weaknesses/{cwe_id}');
      expect(res.status).toBe(404);
      expect(body.error.code).toBe('not_found');
    }
  });
});

describe('GET /v1/weaknesses/{cwe_id}/cves', () => {
  it('returns the same items as GET /cves?cwe=', async () => {
    const viaWeakness = await get('/weaknesses/CWE-287/cves', '/weaknesses/{cwe_id}/cves');
    const viaCves = await get('/cves?cwe=CWE-287', '/cves');
    expect(ids(viaWeakness.body)).toEqual(['CVE-2024-0001']);
    expect(viaWeakness.body.results).toEqual(viaCves.body.results);
  });

  it('works for the NVD placeholders through both routes', async () => {
    expect(ids((await get('/weaknesses/NVD-CWE-noinfo/cves', '/weaknesses/{cwe_id}/cves')).body)).toEqual(['CVE-2024-0004']);
    expect(ids((await get('/cves?cwe=NVD-CWE-noinfo', '/cves')).body)).toEqual(['CVE-2024-0004']);
  });

  it('takes the other /cves filters, but the weakness comes from the path', async () => {
    expect(ids((await get('/weaknesses/CWE-287/cves?kev=false', '/weaknesses/{cwe_id}/cves')).body)).toEqual([]);
    expect(ids((await get('/weaknesses/CWE-287/cves?cwe=CWE-79', '/weaknesses/{cwe_id}/cves')).body)).toEqual(['CVE-2024-0001']);
  });

  it('404s an unknown weakness and 400s bad filters', async () => {
    expect((await get('/weaknesses/CWE-99999/cves', '/weaknesses/{cwe_id}/cves')).res.status).toBe(404);
    expect((await get('/weaknesses/CWE-287/cves?severity=extreme', '/weaknesses/{cwe_id}/cves')).res.status).toBe(400);
  });
});
