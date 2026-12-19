import { describe, expect, it } from 'vitest';
import { resolvePageHead, type PageData } from '../../server/services/page-head';
import { DOC_PAGES } from '../../client/src/lib/docs/content';

// WHA-108: the pages that had no structured data now carry a breadcrumb trail.
const data = {
  listPosts: async () => [],
  getLatestArticles: async () => [],
} as unknown as PageData;

type Node = { '@type': string; itemListElement?: { position: number; name: string; item: string }[]; breadcrumb?: unknown };
const graph = (head: { jsonLd?: unknown }): Node[] => ((head.jsonLd as { '@graph': Node[] })?.['@graph']) ?? [];
const crumbs = (head: { jsonLd?: unknown }) => graph(head).find((n) => n['@type'] === 'BreadcrumbList')?.itemListElement ?? [];

describe('breadcrumb data on the plain pages (WHA-108)', () => {
  it.each([
    ['/blog', ['Home', 'Blog']],
    ['/threatfeed', ['Home', 'Threat feed']],
    ['/feeds', ['Home', 'RSS and JSON feeds']],
    ['/docs', ['Home', 'API docs']],
    ['/docs/data-sources', ['Home', 'API docs', 'Data sources and freshness']],
    ['/docs/reference', ['Home', 'API docs', 'API reference']],
  ])('%s has a trail of %j', async (path, names) => {
    const head = await resolvePageHead(path, data);
    expect(head.status).toBe(200);
    const items = crumbs(head);
    expect(items.map((i) => i.name)).toEqual(names);
    expect(items.map((i) => i.position)).toEqual(names.map((_, i) => i + 1));
    expect(items[0].item).toBe('https://www.whatcyber.com/');
    expect(items[items.length - 1].item).toBe(`https://www.whatcyber.com${path}`);
    expect(graph(head).some((n) => n.breadcrumb)).toBe(true);
  });

  it('gives every docs page a trail ending at its own address', async () => {
    for (const page of DOC_PAGES) {
      const items = crumbs(await resolvePageHead(page.path, data));
      expect(items.length, page.path).toBeGreaterThanOrEqual(2);
      expect(items[items.length - 1].item).toBe(`https://www.whatcyber.com${page.path}`);
    }
  });

  it('types single documents as WebPage and lists as CollectionPage', async () => {
    const type = async (path: string) => graph(await resolvePageHead(path, data)).find((n) => n['@type'] === 'WebPage' || n['@type'] === 'CollectionPage')?.['@type'];
    expect(await type('/feeds')).toBe('WebPage');
    expect(await type('/docs/data-sources')).toBe('WebPage');
    expect(await type('/blog')).toBe('CollectionPage');
  });

  it('adds no FAQ markup', async () => {
    for (const path of ['/blog', '/threatfeed', '/feeds', '/docs']) {
      expect(JSON.stringify((await resolvePageHead(path, data)).jsonLd)).not.toContain('FAQPage');
    }
  });
});
