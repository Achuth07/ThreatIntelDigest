import { describe, expect, it } from 'vitest';
import { PATCH_TUESDAY_FIRST_MONTH, availableMonths, patchTuesdayAnswer, patchTuesdayDate, patchTuesdayFaq, patchTuesdayMeta } from '../../client/src/lib/patch-tuesday';
import { buildReport, cvrfId, monthsToRefresh, reduceCvrf } from '../../server/services/patch-tuesday';
import { resolvePageHead, type PageData } from '../../server/services/page-head';
import { renderPatchTuesdayBody } from '../../server/services/page-body';
import { renderSitemap } from '../../server/services/sitemap';

const vuln = (cve: string, opts: { first?: string; severity?: string; impact?: string; flags?: string; mariner?: boolean; score?: number } = {}) => ({
  CVE: cve,
  Title: { Value: `${cve} title` },
  Notes: opts.mariner ? [{ Title: 'Mariner' }] : [{ Title: 'Microsoft' }],
  Threats: [
    ...(opts.impact ? [{ Type: 0, Description: { Value: opts.impact } }] : []),
    ...(opts.severity ? [{ Type: 3, Description: { Value: opts.severity } }, { Type: 3, Description: { Value: 'Moderate' } }] : []),
    ...(opts.flags ? [{ Type: 1, Description: { Value: opts.flags } }] : []),
  ],
  CVSSScoreSets: opts.score ? [{ BaseScore: opts.score }, { BaseScore: opts.score - 1 }] : [],
  RevisionHistory: [{ Number: '2.0', Date: '2026-12-15T10:00:00' }, { Number: '1.0', Date: `${opts.first ?? '2026-12-08'}T18:00:00` }],
});

const doc = {
  DocumentTracking: { CurrentReleaseDate: '2026-12-17T01:10:06' },
  Vulnerability: [
    vuln('CVE-2026-0001', { severity: 'Critical', impact: 'Remote Code Execution', flags: 'Publicly Disclosed:Yes;Exploited:Yes', score: 9.8 }),
    vuln('CVE-2026-0002', { severity: 'Important', impact: 'Elevation of Privilege', score: 7.8 }),
    vuln('CVE-2026-0003', { severity: 'Important', mariner: true }),
    vuln('CVE-2026-0004', { first: '2026-12-03', severity: 'Important' }), // another day
    vuln('CVE-2026-0005', { first: '2026-12-09', flags: 'Exploited:Yes' }), // another day, even though flagged
    { ...vuln('ADV260002', {}), CVE: 'ADV260002' }, // advisory, not a CVE
    vuln('CVE-2026-0006', { flags: 'Publicly Disclosed:Yes;Exploited:No' }),
  ],
};

describe('Patch Tuesday dates (WHA-27)', () => {
  it('finds the second Tuesday', () => {
    expect(patchTuesdayDate('2026-12')).toBe('2026-12-08');
    expect(patchTuesdayDate('2027-01')).toBe('2027-01-12');
    expect(patchTuesdayDate('2026-11')).toBe('2026-11-10');
    expect(patchTuesdayDate('2026-10')).toBe('2026-10-13');
    expect(cvrfId('2026-12')).toBe('2026-Dec');
  });

  it('lists a month once its Patch Tuesday has begun', () => {
    expect(availableMonths(new Date('2026-12-07T12:00:00Z'))).toEqual(['2026-11', '2026-10']);
    expect(availableMonths(new Date('2026-12-08T00:30:00Z'))[0]).toBe('2026-12');
    expect(availableMonths(new Date('2026-09-30T00:00:00Z'))).toEqual([]);
    expect(availableMonths(new Date('2027-01-20T00:00:00Z')).at(-1)).toBe(PATCH_TUESDAY_FIRST_MONTH);
  });
});

describe('reducing Microsoft\'s document', () => {
  const records = reduceCvrf(doc, '2026-12-08');

  it('keeps only CVEs first released on Patch Tuesday', () => {
    expect(records.map((r) => r.cve)).toEqual(['CVE-2026-0001', 'CVE-2026-0002', 'CVE-2026-0003', 'CVE-2026-0006']);
  });

  it('reads severity (highest), impact, score, flags and the Azure Linux tag', () => {
    const [a, , c, d] = records;
    expect(a).toMatchObject({ severity: 'Critical', impact: 'Remote Code Execution', cvss: 9.8, exploited: true, disclosed: true, azureLinux: false });
    expect(c.azureLinux).toBe(true);
    expect(d).toMatchObject({ exploited: false, disclosed: true, severity: null, cvss: null });
  });
});

describe('the report', () => {
  const lookup = { epss: new Map<string, number | null>([['CVE-2026-0001', 0.9], ['CVE-2026-0002', 0.2], ['CVE-2026-0006', null]]), kev: new Map([['CVE-2026-0001', '2026-12-09']]) };
  const report = buildReport('2026-12', reduceCvrf(doc, '2026-12-08'), lookup, { generatedAt: '2026-12-17T20:00:00.000Z', sourceUpdated: null });

  it('splits Microsoft products from Azure Linux and counts the flags', () => {
    expect(report).toMatchObject({ total: 4, azureLinux: 1, microsoft: 3, exploitedCount: 1, disclosedCount: 2, kevCount: 1, epssKnown: 2, epss10: 2, releaseDate: '2026-12-08', label: 'December 2026' });
    expect(report.severity).toEqual({ critical: 1, important: 1, moderate: 0, low: 0, unrated: 1 });
    expect(report.exploited.map((r) => r.cve)).toEqual(['CVE-2026-0001']);
    expect(report.exploited[0]).toMatchObject({ inKev: true, kevAdded: '2026-12-09', epss: 0.9 });
    expect(report.disclosed.map((r) => r.cve)).toEqual(['CVE-2026-0006']);
    expect(report.topEpss.map((r) => r.cve)).toEqual(['CVE-2026-0002']);
  });

  it('writes the numbers into its text', () => {
    expect(patchTuesdayAnswer(report)).toContain('4 CVEs: 3 in Microsoft products and 1 in Azure Linux');
    expect(patchTuesdayMeta(report).title).toContain('December 2026');
    expect(patchTuesdayFaq(report)).toHaveLength(3);
    const html = renderPatchTuesdayBody(report);
    expect(html.match(/<h1>/g)).toHaveLength(1);
    expect(html).toContain('href="/cve/CVE-2026-0001"');
    expect(html).toContain('<table>');
  });
});

describe('the daily refresh', () => {
  const now = new Date('2026-12-17T20:00:00Z');
  it('builds missing months and refreshes recent ones, but not old ones', () => {
    const stored = new Map([
      ['2026-12', '2026-12-16T20:00:00.000Z'], // inside the 14 days and older than 20 hours
      ['2026-11', '2026-11-20T20:00:00.000Z'], // past the window
    ]);
    expect(monthsToRefresh(now, stored)).toEqual(['2026-12', '2026-10']);
    expect(monthsToRefresh(now, new Map([['2026-12', '2026-12-17T10:00:00.000Z'], ['2026-11', 'x'], ['2026-10', 'x']]))).toEqual([]);
  });
});

describe('Patch Tuesday pages', () => {
  const report = buildReport('2026-12', reduceCvrf(doc, '2026-12-08'), { epss: new Map(), kev: new Map() }, { generatedAt: '2026-12-17T20:00:00.000Z', sourceUpdated: null });
  const data = {
    getPatchTuesdayReport: async (m: string) => (m === '2026-12' ? report : null),
    getPatchTuesdayIndex: async () => [{ month: '2026-12', label: 'December 2026', releaseDate: '2026-12-08', total: 4, microsoft: 3, azureLinux: 1, exploitedCount: 1 }],
  } as unknown as PageData;

  it('serves the index and a month with their own canonicals and one h1', async () => {
    const index = await resolvePageHead('/reports/patch-tuesday', data);
    expect(index.status).toBe(200);
    expect(index.canonical).toBe('https://www.whatcyber.com/reports/patch-tuesday');
    expect(index.body).toContain('href="/reports/patch-tuesday/2026-12"');
    const page = await resolvePageHead('/reports/patch-tuesday/2026-12', data);
    expect(page.status).toBe(200);
    expect(page.canonical).toBe('https://www.whatcyber.com/reports/patch-tuesday/2026-12');
    expect(JSON.stringify(page.jsonLd)).toContain('"Article"');
    expect(page.body!.match(/<h1>/g)).toHaveLength(1);
    expect(page.noindex).toBeFalsy();
  });

  it('answers 404 for a month with no report or a bad month', async () => {
    for (const path of ['/reports/patch-tuesday/2026-11', '/reports/patch-tuesday/nope']) {
      const head = await resolvePageHead(path, data);
      expect(head.status).toBe(404);
      expect(head.noindex).toBe(true);
    }
  });

  it('keeps the index in the core sitemap even when storage cannot be read', async () => {
    const xml = await renderSitemap('core', () => ({}));
    expect(xml).toContain('<loc>https://www.whatcyber.com/reports/patch-tuesday</loc>');
  });
});
