import { describe, expect, it } from 'vitest';
import { archiveNvdWindow, archiveWindows, buildStoredCve } from '../../server/services/nvd.js';

const nvdCve = (n: number) => ({
  cve: {
    id: `CVE-2019-${String(n).padStart(4, '0')}`, published: '2019-05-16T19:29:00.327', lastModified: '2024-07-24T14:24:35.870', vulnStatus: 'Analyzed',
    descriptions: [{ lang: 'en', value: `Bug ${n}` }], metrics: {}, configurations: [], references: [], weaknesses: [],
  },
});

describe('archiveWindows', () => {
  it('splits a range into non-overlapping windows of at most 119 days', () => {
    const windows = archiveWindows('2020-01-01', '2020-12-31');
    expect(windows[0]).toEqual({ from: '2020-01-01', to: '2020-04-28' });
    expect(windows[1].from).toBe('2020-04-29');
    expect(windows.at(-1)!.to).toBe('2020-12-31');
    for (let i = 1; i < windows.length; i++) {
      expect(Date.parse(windows[i].from) - Date.parse(windows[i - 1].to)).toBe(86_400_000);
      expect((Date.parse(windows[i].to) - Date.parse(windows[i].from)) / 86_400_000).toBeLessThanOrEqual(118);
    }
  });

  it('gives one window for a single day and none for a reversed range', () => {
    expect(archiveWindows('2020-06-01', '2020-06-01')).toEqual([{ from: '2020-06-01', to: '2020-06-01' }]);
    expect(archiveWindows('2020-06-02', '2020-06-01')).toEqual([]);
  });
});

describe('archiveNvdWindow', () => {
  const noWait = async () => {};

  it('writes every record on every page to R2 and counts failures', async () => {
    const urls: string[] = [];
    const uploaded: string[] = [];
    const pages = [Array.from({ length: 2000 }, (_, i) => nvdCve(i)), [nvdCve(5000), nvdCve(5001)]];
    const result = await archiveNvdWindow('2019-01-01', '2019-04-30', {
      deps: {
        wait: noWait,
        fetchJson: async url => { urls.push(url); return { totalResults: 2002, vulnerabilities: pages[urls.length - 1] }; },
        upload: async (id) => { uploaded.push(id); return id !== 'CVE-2019-5001'; },
      },
    });
    expect(result).toEqual({ total: 2002, uploaded: 2001, failed: 1 });
    expect(uploaded).toHaveLength(2002);
    expect(urls[0]).toContain('pubStartDate=2019-01-01T00:00:00.000&pubEndDate=2019-04-30T23:59:59.999&resultsPerPage=2000&startIndex=0');
    expect(urls[1]).toContain('startIndex=2000');
  });

  it('stores the same record the Postgres sync stores', async () => {
    const stored: any[] = [];
    await archiveNvdWindow('2019-01-01', '2019-01-31', {
      deps: { wait: noWait, fetchJson: async () => ({ totalResults: 1, vulnerabilities: [nvdCve(7)] }), upload: async (_id, data) => { stored.push(data); return true; } },
    });
    expect(stored).toEqual([buildStoredCve(nvdCve(7).cve)]);
  });

  it('only counts, writing nothing, with countOnly', async () => {
    let uploads = 0;
    const result = await archiveNvdWindow('2019-01-01', '2019-01-31', {
      countOnly: true,
      deps: { wait: noWait, fetchJson: async url => { expect(url).toContain('resultsPerPage=1'); return { totalResults: 4321, vulnerabilities: [] }; }, upload: async () => { uploads++; return true; } },
    });
    expect(result).toEqual({ total: 4321, uploaded: 0, failed: 0 });
    expect(uploads).toBe(0);
  });

  it('handles a window with no CVEs', async () => {
    const result = await archiveNvdWindow('1999-01-01', '1999-04-30', { deps: { wait: noWait, fetchJson: async () => ({ totalResults: 0, vulnerabilities: [] }), upload: async () => true } });
    expect(result).toEqual({ total: 0, uploaded: 0, failed: 0 });
  });
});
