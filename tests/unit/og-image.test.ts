import { describe, expect, it } from 'vitest';
import { GUIDES } from '../../client/src/lib/guides';
import { ogCardForPath, ogImageForPath, pagePathFromOgUrl } from '../../client/src/lib/og-image';
import { injectHead } from '../../server/services/head-inject';
import { resolvePageHead } from '../../server/services/page-head';
import { renderCardPng } from '../../server/services/og-render';

// WHA-111: guides and reports get their own social preview card, drawn from the page path alone.

const NOW = new Date('2026-12-19T12:00:00Z');

describe('ogCardForPath', () => {
  it('has a card for every guide, titled like the guide', () => {
    for (const g of GUIDES) expect(ogCardForPath(`/guides/${g.slug}`, NOW)).toMatchObject({ kicker: 'GUIDE', title: g.title });
  });
  it('has cards for the report indexes and for months that have a report', () => {
    expect(ogCardForPath('/reports/kev', NOW)?.kicker).toBe('CISA KEV REPORTS');
    expect(ogCardForPath('/reports/kev/2026-11', NOW)).toMatchObject({ kicker: 'CISA KEV REPORT', title: 'November 2026' });
    expect(ogCardForPath('/reports/patch-tuesday', NOW)?.kicker).toBe('PATCH TUESDAY REPORTS');
    expect(ogCardForPath('/reports/patch-tuesday/2026-12', NOW)).toMatchObject({ kicker: 'PATCH TUESDAY REPORT', title: 'December 2026' });
  });
  it('has no card for pages that do not exist', () => {
    for (const p of ['/guides/nope', '/reports/kev/2030-01', '/reports/kev/2026-13', '/reports/patch-tuesday/2026-01', '/reports/other', '/reports/kev/2026-11/x', '/cve/CVE-2024-1', '/', '/guides']) {
      expect(ogCardForPath(p, NOW), p).toBeNull();
    }
  });
});

describe('image urls', () => {
  it('round-trips between a page path and its image address', () => {
    const url = ogImageForPath('/reports/kev/2026-11', NOW)!;
    expect(url).toBe('https://www.whatcyber.com/og/reports/kev/2026-11.png');
    expect(pagePathFromOgUrl(new URL(url).pathname)).toBe('/reports/kev/2026-11');
    expect(ogImageForPath('/guides/' + GUIDES[0].slug + '/', NOW)).toBe(`https://www.whatcyber.com/og/guides/${GUIDES[0].slug}.png`);
    expect(ogImageForPath('/about', NOW)).toBeUndefined();
  });
});

describe('page heads', () => {
  const data: any = {
    getKevReport: async () => ({ label: 'November 2026', total: 3, vendors: [], timing: { median: null }, ransomware: { count: 0 }, updatedAt: '2026-12-01' }),
    getKevReportIndex: async () => [],
    getPatchTuesdayIndex: async () => [],
  };
  it('a guide points at its own image, with size and alt text', async () => {
    const head = await resolvePageHead(`/guides/${GUIDES[0].slug}`, data);
    expect(head.image).toContain(`/og/guides/${GUIDES[0].slug}.png`);
    const html = injectHead('<html><head></head><body></body></html>', head);
    expect(html).toContain(`<meta property="og:image" content="https://www.whatcyber.com/og/guides/${GUIDES[0].slug}.png">`);
    expect(html).toContain('og:image:width');
    expect(html).toContain('<meta property="og:image:alt" content="Guide: ');
    expect(html).toContain('twitter:image:alt');
  });
  it('report indexes have their own image and ordinary pages keep the shared one', async () => {
    expect((await resolvePageHead('/reports/kev', data)).image).toContain('/og/reports/kev.png');
    expect((await resolvePageHead('/reports/patch-tuesday', data)).image).toContain('/og/reports/patch-tuesday.png');
    expect((await resolvePageHead('/about', data)).image).toBeUndefined();
  });
});

describe('renderCardPng', () => {
  it('draws a 1200x630 PNG', async () => {
    const png = await renderCardPng(ogCardForPath(`/guides/${GUIDES[1].slug}`, NOW)!);
    expect([...png.subarray(0, 4)]).toEqual([0x89, 0x50, 0x4e, 0x47]);
    expect(png.readUInt32BE(16)).toBe(1200);
    expect(png.readUInt32BE(20)).toBe(630);
  });
});
