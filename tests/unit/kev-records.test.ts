import { describe, expect, it } from 'vitest';
import { fillMissingCveRecords, type FillDeps } from '../../server/services/kev-records';
import { buildStoredCve } from '../../server/services/nvd';

const nvdEntry = (id: string) => ({
  id, published: '2008-10-23T22:00:01.493', lastModified: '2025-04-09T00:30:58.490', vulnStatus: 'Analyzed',
  descriptions: [{ lang: 'es', value: 'no' }, { lang: 'en', value: `About ${id}` }],
  metrics: {
    cvssMetricV31: [{ cvssData: { baseScore: 9.8, baseSeverity: 'CRITICAL', vectorString: 'CVSS:3.1/AV:N' }, exploitabilityScore: 3.9, impactScore: 5.9 }],
    cvssMetricV2: [{ cvssData: { baseScore: 10 }, baseSeverity: 'HIGH' }],
  },
  weaknesses: [{ description: [{ lang: 'en', value: 'CWE-94' }] }],
  configurations: [{ nodes: [{ cpeMatch: [
    { criteria: 'cpe:2.3:o:microsoft:windows_xp:sp2:*:*:*:*:*:*:*' },
    { criteria: 'cpe:2.3:o:microsoft:windows_xp:sp3:*:*:*:*:*:*:*' },
    { criteria: 'cpe:2.3:o:microsoft:*:*:*:*:*:*:*:*:*' },
  ] }] }],
  references: [{ url: 'https://example.com/a', source: 'secure@microsoft.com', tags: ['Patch'] }, { url: 'https://example.com/b' }],
});

function fakeDeps(stored: Set<string>, nvd: Record<string, any>, clock = { t: 0 }): FillDeps & { uploads: Map<string, any> } {
  const uploads = new Map<string, any>();
  return {
    uploads,
    exists: async id => stored.has(id),
    fetchCve: async id => { if (nvd[id] instanceof Error) throw nvd[id]; return nvd[id] ?? null; },
    upload: async (id, record) => { uploads.set(id, record); return true; },
    wait: async ms => { clock.t += ms; },
    now: () => clock.t,
  };
}

describe('buildStoredCve', () => {
  it('builds the record the CVE pages read', () => {
    expect(buildStoredCve(nvdEntry('CVE-2008-4250'))).toEqual({
      id: 'CVE-2008-4250', description: 'About CVE-2008-4250',
      publishedDate: '2008-10-23T22:00:01.493', lastModifiedDate: '2025-04-09T00:30:58.490', vulnStatus: 'Analyzed',
      cvssV3Score: 9.8, cvssV3Severity: 'CRITICAL', cvssV2Score: 10, cvssV2Severity: 'HIGH', cvssVector: 'CVSS:3.1/AV:N',
      exploitabilityScore: 3.9, impactScore: 5.9, weaknesses: ['CWE-94'], vendors: ['microsoft'],
      affectedProducts: [{ vendor: 'microsoft', product: 'windows_xp', versions: ['sp2', 'sp3'] }],
      references: [
        { url: 'https://example.com/a', source: 'secure@microsoft.com', tags: ['Patch'] },
        { url: 'https://example.com/b', source: 'Unknown', tags: [] },
      ],
    });
  });

  it('copes with a CVE NVD has not analysed', () => {
    const record = buildStoredCve({ id: 'CVE-2026-1', published: 'p', lastModified: 'm', vulnStatus: 'Received' });
    expect(record).toMatchObject({ description: 'No description available', cvssV3Score: null, cvssV2Score: null, vendors: [], references: [] });
  });
});

describe('fillMissingCveRecords', () => {
  it('writes only the records R2 lacks', async () => {
    const deps = fakeDeps(new Set(['CVE-2021-44228']), { 'CVE-2008-4250': nvdEntry('CVE-2008-4250') });
    const result = await fillMissingCveRecords(['CVE-2021-44228', 'CVE-2008-4250'], {}, deps);
    expect(result).toEqual({ missing: 1, written: ['CVE-2008-4250'], skipped: [] });
    expect(deps.uploads.get('CVE-2008-4250').description).toBe('About CVE-2008-4250');
  });

  it('skips CVEs NVD does not have yet or fails on, and retries them next run', async () => {
    const deps = fakeDeps(new Set(), { a: null, b: new Error('NVD answered 503'), c: nvdEntry('c') });
    expect(await fillMissingCveRecords(['a', 'b', 'c'], {}, deps)).toEqual({ missing: 3, written: ['c'], skipped: ['a', 'b'] });
  });

  it('stops at the limit and the time budget', async () => {
    const ids = Array.from({ length: 10 }, (_, i) => `CVE-2009-000${i}`);
    const nvd = Object.fromEntries(ids.map(id => [id, nvdEntry(id)]));
    expect((await fillMissingCveRecords(ids, { limit: 3 }, fakeDeps(new Set(), nvd))).written).toHaveLength(3);
    // Requests start at 0, 0.7 and 1.4 s; the next would start at 2.1 s, past a 1.5 s budget.
    expect((await fillMissingCveRecords(ids, { budgetMs: 1_500 }, fakeDeps(new Set(), nvd))).written).toHaveLength(3);
  });

  it('lets an R2 outage fail the step instead of refetching everything', async () => {
    const deps = fakeDeps(new Set(), {});
    deps.exists = async () => { throw new Error('R2 is down'); };
    await expect(fillMissingCveRecords(['CVE-2008-4250'], {}, deps)).rejects.toThrow('R2 is down');
  });
});
