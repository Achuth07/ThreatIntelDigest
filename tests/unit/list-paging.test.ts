import { describe, expect, it } from 'vitest';
import { pagedMeta, STATIC_PAGE_META } from '../../client/src/lib/page-meta.js';
import { resolvePageHead } from '../../server/services/page-head.js';

// WHA-103: each page of a paged list has its own title, and a page past the last one is a 404.

const kevPage = async (page: number) => ({ page, total: 120, totalPages: 3, topVendors: [], entries: [] });
const actorsPage = async (page: number) => ({ page, total: 30, totalPages: 2, latest: null, entries: [] });
const data = { getKevPage: kevPage, getActorsPage: actorsPage } as any;

describe('paged lists (WHA-103)', () => {
  it('keeps the first page as it was', async () => {
    const head = await resolvePageHead('/cisa-kev', data);
    expect(head.status).toBe(200);
    expect(head.title).toBe(STATIC_PAGE_META['/cisa-kev'].title);
  });

  it('gives later pages their own title and description', async () => {
    const two = await resolvePageHead('/cisa-kev', data, '?page=2');
    const three = await resolvePageHead('/cisa-kev', data, '?page=3');
    expect(two.title).toBe('CISA KEV Tracker: Known Exploited Vulnerabilities, Page 2 | WhatCyber');
    expect(three.title).not.toBe(two.title);
    expect(two.description).toMatch(/^Page 2\. /);
    expect((await resolvePageHead('/threat-actors', data, '?page=2')).title).toBe('Threat Actors Directory: APT Groups and Intrusion Sets, Page 2');
  });

  it('returns 404 past the last page', async () => {
    for (const [path, last] of [['/cisa-kev', 3], ['/threat-actors', 2]] as const) {
      expect((await resolvePageHead(path, data, `?page=${last}`)).status).toBe(200);
      const past = await resolvePageHead(path, data, `?page=${last + 1}`);
      expect(past.status).toBe(404);
      expect(past.noindex).toBe(true);
      expect((await resolvePageHead(path, data, '?page=999')).status).toBe(404);
    }
  });

  it('treats a missing or bad page number as page 1', async () => {
    for (const search of ['?page=0', '?page=abc', '?page=-4']) {
      const head = await resolvePageHead('/cisa-kev', data, search);
      expect(head.status).toBe(200);
      expect(head.title).toBe(STATIC_PAGE_META['/cisa-kev'].title);
    }
  });

  it('keeps every title within 70 characters', () => {
    for (const path of ['/cisa-kev', '/threat-actors']) {
      for (const page of [2, 38, 999]) expect(pagedMeta(STATIC_PAGE_META[path], page).title.length).toBeLessThanOrEqual(70);
    }
  });
});
