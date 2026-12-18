import { describe, expect, it } from 'vitest';
import { resolvePageHead } from '../../server/services/page-head.js';
import { aboutJsonLd } from '../../client/src/lib/jsonld.js';
import { GUIDE_AUTHOR, authorPath, profileLabel } from '../../client/src/lib/guides.js';

// WHA-105: /about names who builds the site, explains how the data is collected and corrected,
// and carries AboutPage and Person structured data that points at the author page.

const graph = (jsonLd: any) => jsonLd['@graph'] as any[];
const node = (jsonLd: any, type: string) => graph(jsonLd).find((n) => n['@type'] === type);

describe('About page (WHA-105)', () => {
  it('names the author, links the author page and explains the method', async () => {
    const head = await resolvePageHead('/about', {} as any);
    expect(head.status).toBe(200);
    expect(head.title.length).toBeLessThanOrEqual(70);
    expect(head.description).toContain(GUIDE_AUTHOR.name);
    expect(head.body).toContain(`href="${authorPath(GUIDE_AUTHOR.slug)}"`);
    expect(head.body).toContain(GUIDE_AUTHOR.bio);
    for (const text of ['How the data is collected and checked', 'National Vulnerability Database', 'MITRE ATT&amp;CK', '/api/v1/status', 'Corrections', 'contact@whatcyber.com']) {
      expect(head.body).toContain(text);
    }
  });

  it('has AboutPage, Organization with founder and a Person that matches the author page', async () => {
    const head = await resolvePageHead('/about', {} as any);
    const page = node(head.jsonLd, 'AboutPage');
    const org = node(head.jsonLd, 'Organization');
    const person = node(head.jsonLd, 'Person');
    expect(page.url).toBe('https://www.whatcyber.com/about');
    expect(page.mainEntity['@id']).toBe(org['@id']);
    expect(org.founder['@id']).toBe(person['@id']);
    expect(person.name).toBe(GUIDE_AUTHOR.name);

    const author = await resolvePageHead(authorPath(GUIDE_AUTHOR.slug), {} as any);
    expect(node(author.jsonLd, 'Person')['@id']).toBe(person['@id']);

    // Every @id reference in the graph resolves to a node in it.
    const ids = new Set(graph(head.jsonLd).map((n) => n['@id']));
    const refs = JSON.stringify(head.jsonLd).match(/"@id":"[^"]+"/g)!.map((r) => r.slice(7, -1));
    for (const ref of refs) expect(ids.has(ref)).toBe(true);
  });

  it('adds profile links as sameAs only when there are some', () => {
    const base = { title: 't', description: 'd', authorName: 'A', authorJobTitle: 'J', authorBio: 'B', authorPath: '/authors/a' };
    expect(node(aboutJsonLd(base), 'Person').sameAs).toBeUndefined();
    const url = 'https://www.linkedin.com/in/example';
    expect(node(aboutJsonLd({ ...base, authorSameAs: [url] }), 'Person').sameAs).toEqual([url]);
    expect(profileLabel(url)).toBe('LinkedIn');
    expect(profileLabel('https://example.org/me')).toBe('example.org');
  });
});
