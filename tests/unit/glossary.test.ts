import { describe, expect, it } from 'vitest';
import { GLOSSARY, GLOSSARY_TOPICS, findTerm, termMeta, termPath } from '../../client/src/lib/glossary';
import { GLOSSARY_LINKS } from '../../client/src/lib/glossary-links';
import { renderCveBody, renderGlossaryIndexBody } from '../../server/services/page-body';
import { resolvePageHead, type PageData } from '../../server/services/page-head';
import { renderSitemap } from '../../server/services/sitemap';

// Glossary pages need no data, so a data source that fails on any call proves it.
const noData = new Proxy({} as PageData, { get: () => () => { throw new Error('unexpected data call'); } });

describe('glossary content (WHA-25)', () => {
  it('has 30 terms with unique slugs and a known topic', () => {
    expect(GLOSSARY).toHaveLength(30);
    expect(new Set(GLOSSARY.map((t) => t.slug)).size).toBe(30);
    for (const t of GLOSSARY) {
      expect(t.slug).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/);
      expect(GLOSSARY_TOPICS).toContain(t.topic);
    }
  });

  it('gives each term a definition, a reason, details and links into the site', () => {
    for (const t of GLOSSARY) {
      expect(t.definition.split(/(?<=\.)\s+/).length, t.slug).toBeGreaterThanOrEqual(2);
      expect(t.why.length, t.slug).toBeGreaterThan(40);
      expect(t.details.length, t.slug).toBeGreaterThan(0);
      expect(t.links.length, t.slug).toBeGreaterThan(0);
      for (const l of t.links) expect(l.href, t.slug).toMatch(/^\//);
      expect(termMeta(t).description.length, t.slug).toBeLessThanOrEqual(160);
    }
  });

  it('only points at terms that exist', () => {
    for (const t of GLOSSARY) {
      for (const slug of t.related) {
        expect(findTerm(slug), `${t.slug} -> ${slug}`).not.toBeNull();
        expect(slug).not.toBe(t.slug);
      }
    }
    for (const t of Object.values(GLOSSARY_LINKS).flat()) expect(findTerm(t.slug), t.slug).not.toBeNull();
  });
});

describe('glossary pages', () => {
  it('serves the index with every term linked', async () => {
    const head = await resolvePageHead('/glossary', noData);
    expect(head.status).toBe(200);
    expect(head.canonical).toBe('https://www.whatcyber.com/glossary');
    for (const t of GLOSSARY) expect(head.body).toContain(`href="${termPath(t.slug)}"`);
    expect(renderGlossaryIndexBody().match(/<h1>/g)).toHaveLength(1);
  });

  it('serves a term with its own title, canonical, structured data and one heading', async () => {
    const head = await resolvePageHead('/glossary/kerberoasting', noData);
    expect(head.status).toBe(200);
    expect(head.title).toBe('What is Kerberoasting? Definition and why it matters | WhatCyber');
    expect(head.canonical).toBe('https://www.whatcyber.com/glossary/kerberoasting');
    expect(JSON.stringify(head.jsonLd)).toContain('"DefinedTerm"');
    expect(head.body!.match(/<h1>/g)).toHaveLength(1);
    expect(head.noindex).toBeFalsy();
  });

  it('answers 404 for a term that does not exist', async () => {
    const head = await resolvePageHead('/glossary/nope', noData);
    expect(head.status).toBe(404);
    expect(head.noindex).toBe(true);
  });

  it('is in the core sitemap', async () => {
    const xml = await renderSitemap('core', () => ({}));
    expect(xml).toContain('<loc>https://www.whatcyber.com/glossary</loc>');
    for (const t of GLOSSARY) expect(xml).toContain(`<loc>https://www.whatcyber.com${termPath(t.slug)}</loc>`);
  });

  it('is linked from CVE pages', () => {
    expect(renderCveBody({ id: 'CVE-2021-44228', kev: null, nvd: null })).toContain('href="/glossary/epss"');
  });
});
