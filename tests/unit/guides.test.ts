import { describe, expect, it } from 'vitest';
import { GUIDES, GUIDE_AUTHOR, guidePath } from '../../client/src/lib/guides';
import { findTerm } from '../../client/src/lib/glossary';
import { PRIORITISE_RULES } from '../../client/src/lib/prioritise-content';
import { parseMarkdown } from '../../client/src/lib/docs/markdown';
import { resolvePageHead, type PageData } from '../../server/services/page-head';
import { renderSitemap } from '../../server/services/sitemap';

const noData = new Proxy({} as PageData, { get: () => () => { throw new Error('unexpected data call'); } });

const internalLinks = (markdown: string) => [...markdown.matchAll(/\]\((\/[^)\s]*)\)/g)].map((m) => m[1]);

describe('guides content (WHA-26)', () => {
  it('has two guides with unique slugs and a byline', () => {
    expect(GUIDES).toHaveLength(2);
    expect(new Set(GUIDES.map((g) => g.slug)).size).toBe(2);
    expect(GUIDE_AUTHOR.name).toBe('Achuth Chandra');
    expect(GUIDE_AUTHOR.bio).toContain('vulnerability management');
  });

  it('starts each guide with one h1 that matches its title', () => {
    for (const g of GUIDES) {
      const h1 = parseMarkdown(g.markdown).filter((b) => b.type === 'heading' && b.level === 1);
      expect(h1).toHaveLength(1);
      expect(g.markdown.startsWith(`# ${g.title}`)).toBe(true);
    }
  });

  it('links only to pages that exist', () => {
    const guidePaths = GUIDES.map((g) => guidePath(g.slug));
    const fixed = ['/cisa-kev', '/feeds', '/contact', '/reports/kev', '/tools/cve-prioritiser', '/tools/kev-exposure-checker'];
    for (const g of GUIDES) {
      for (const href of internalLinks(g.markdown)) {
        if (href.startsWith('/glossary/')) expect(findTerm(href.split('/')[2]), href).toBeTruthy();
        else if (href.startsWith('/cve/')) expect(href).toMatch(/^\/cve\/CVE-\d{4}-\d{4,}$/);
        else expect([...guidePaths, ...fixed], href).toContain(href);
      }
    }
  });

  it('keeps the tier rules in the prioritising guide in step with the tool', () => {
    const guide = GUIDES.find((g) => g.slug === 'prioritise-patching-kev-epss-cvss')!;
    expect(PRIORITISE_RULES.map((r) => r.label)).toEqual(['Patch now', 'Patch soon', 'Plan the fix', 'Routine']);
    for (const r of PRIORITISE_RULES) expect(guide.markdown).toContain(r.label);
    expect(guide.markdown).toContain('EPSS is 10% or higher, or CVSS v3 is 9.0 or higher');
    expect(guide.markdown).toContain('CVSS v3 of 7.0 or higher, or EPSS of 1% or higher');
  });

  it('does not call the product free', () => {
    for (const g of GUIDES) expect(g.markdown).not.toMatch(/WhatCyber[^.]{0,40}\bis free\b/i);
  });
});

describe('guide pages', () => {
  it('serves the index with each guide linked', async () => {
    const head = await resolvePageHead('/guides', noData);
    expect(head.status).toBe(200);
    expect(head.canonical).toBe('https://www.whatcyber.com/guides');
    for (const g of GUIDES) expect(head.body).toContain(`href="${guidePath(g.slug)}"`);
    expect(head.body!.match(/<h1[ >]/g)).toHaveLength(1);
  });

  it('serves a guide with its own title, canonical, article data, byline and one h1', async () => {
    for (const g of GUIDES) {
      const head = await resolvePageHead(guidePath(g.slug), noData);
      expect(head.status).toBe(200);
      expect(head.title).toBe(`${g.title} | WhatCyber`);
      expect(head.canonical).toBe(`https://www.whatcyber.com${guidePath(g.slug)}`);
      const ld = JSON.stringify(head.jsonLd);
      expect(ld).toContain('"Article"');
      expect(ld).toContain('Achuth Chandra');
      expect(head.body!.match(/<h1[ >]/g)).toHaveLength(1);
      expect(head.body).toContain('By <a href="/authors/achuth-chandra">Achuth Chandra</a>, Security Engineer');
      expect(head.body).toContain('<table>');
      expect(head.noindex).toBeFalsy();
    }
  });

  it('answers 404 for a guide that does not exist', async () => {
    const head = await resolvePageHead('/guides/nope', noData);
    expect(head.status).toBe(404);
    expect(head.noindex).toBe(true);
  });

  it('is in the core sitemap', async () => {
    const xml = await renderSitemap('core', () => ({}));
    expect(xml).toContain('<loc>https://www.whatcyber.com/guides</loc>');
    for (const g of GUIDES) expect(xml).toContain(`<loc>https://www.whatcyber.com${guidePath(g.slug)}</loc>`);
  });
});

describe('author page (WHA-27)', () => {
  it('serves the author with a profile, one h1 and the guides, and 404s anyone else', async () => {
    const head = await resolvePageHead('/authors/achuth-chandra', noData);
    expect(head.status).toBe(200);
    expect(head.canonical).toBe('https://www.whatcyber.com/authors/achuth-chandra');
    expect(JSON.stringify(head.jsonLd)).toContain('"ProfilePage"');
    expect(head.body!.match(/<h1>/g)).toHaveLength(1);
    expect(head.body).toContain(GUIDE_AUTHOR.bio);
    for (const g of GUIDES) expect(head.body).toContain(`href="${guidePath(g.slug)}"`);
    expect((await resolvePageHead('/authors/someone-else', noData)).status).toBe(404);
  });

  it('is linked from each guide and named in its structured data by reference', async () => {
    for (const g of GUIDES) {
      const head = await resolvePageHead(guidePath(g.slug), noData);
      expect(head.body).toContain('href="/authors/achuth-chandra"');
      const ld = JSON.stringify(head.jsonLd);
      expect(ld).toContain('"author":{"@id":"https://www.whatcyber.com/authors/achuth-chandra#person"}');
      expect(ld).toContain('"@type":"Person"');
    }
  });

  it('is in the core sitemap', async () => {
    expect(await renderSitemap('core', () => ({}))).toContain('<loc>https://www.whatcyber.com/authors/achuth-chandra</loc>');
  });
});
