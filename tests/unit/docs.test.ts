import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { OUTPUTS } from '../../scripts/build-docs';
import { DOC_PAGES } from '../../client/src/lib/docs/content';
import { ENDPOINTS } from '../../client/src/lib/docs/endpoints';
import { DOCS_PATHS, REFERENCE_META, docTitle } from '../../client/src/lib/docs/meta';
import { inlineText, markdownToHtml, parseMarkdown, type Inline } from '../../client/src/lib/docs/markdown';
import { resolvePageHead, type PageData } from '../../server/services/page-head';
import { ADMIN_LIMITS, IP_LIMITS } from '../../server/api-v1/rate-limit';
import { OPERATION_IDS } from '../../server/api-v1/openapi';

// The developer docs (WHA-71). Content lives in docs/api/*.md and is compiled by npm run docs.

const noData = {} as PageData; // Docs pages never read the database.

describe('generated docs modules', () => {
  it.each(Object.entries(OUTPUTS))('%s is up to date (run npm run docs)', (file, build) => {
    expect(readFileSync(file, 'utf8')).toBe(build());
  });

  it('lists every API operation in the endpoint index', () => {
    expect(ENDPOINTS.map((e) => e.operationId).sort()).toEqual(Object.values(OPERATION_IDS).sort());
  });
});

describe('docs Markdown', () => {
  it('groups consecutive code blocks and gives headings ids', () => {
    const blocks = parseMarkdown('## Make a call\n\n```bash\ncurl x\n```\n\n```python\nprint(1)\n```\n\nText\n\n```js\nx\n```');
    expect(blocks[0]).toMatchObject({ type: 'heading', level: 2, id: 'make-a-call' });
    expect(blocks[1]).toMatchObject({ type: 'code', samples: [{ label: 'curl' }, { label: 'Python' }] });
    expect(blocks[3]).toMatchObject({ type: 'code', samples: [{ label: 'JavaScript' }] });
  });

  it('escapes HTML and drops unsafe links', () => {
    const html = markdownToHtml('A <b> & [bad](javascript:alert) [ok](/docs) [ext](https://example.com) `<x>`');
    expect(html).toBe('<p>A &lt;b&gt; &amp; bad <a href="/docs">ok</a> <a href="https://example.com" rel="noopener">ext</a> <code>&lt;x&gt;</code></p>');
  });

  it('writes tables, lists and notes', () => {
    expect(markdownToHtml('| a | b |\n| --- | --- |\n| `1` | 2 |')).toBe('<table><thead><tr><th>a</th><th>b</th></tr></thead><tbody><tr><td><code>1</code></td><td>2</td></tr></tbody></table>');
    expect(markdownToHtml('- one\n- **two**')).toBe('<ul><li>one</li><li><strong>two</strong></li></ul>');
    expect(markdownToHtml('> **Note.** Hi')).toBe('<blockquote><p><strong>Note.</strong> Hi</p></blockquote>');
  });
});

describe('docs content', () => {
  const links = (nodes: Inline[]): string[] =>
    nodes.flatMap((n) => (n.type === 'link' ? [n.href, ...links(n.children)] : n.type === 'strong' ? links(n.children) : []));
  const allLinks = DOC_PAGES.flatMap((page) =>
    parseMarkdown(page.markdown).flatMap((block) => {
      if (block.type === 'paragraph' || block.type === 'heading') return links(block.children);
      if (block.type === 'list') return block.items.flatMap(links);
      if (block.type === 'note') return block.children.flatMap(links);
      if (block.type === 'table') return [...block.head, ...block.rows.flat()].flatMap(links);
      return [];
    }));

  it('links only to docs pages that exist', () => {
    const docsLinks = allLinks.filter((href) => href.startsWith('/docs'));
    expect(docsLinks.length).toBeGreaterThan(10);
    for (const href of docsLinks) expect(DOCS_PATHS, href).toContain(href.split('#')[0]);
  });

  it('states the rate limits the API enforces', () => {
    const page = DOC_PAGES.find((p) => p.slug === 'rate-limits')!.markdown;
    expect(IP_LIMITS).toEqual([{ name: 'ip-minute', max: 30, windowSeconds: 60 }]);
    expect(ADMIN_LIMITS.map((l) => [l.max, l.windowSeconds])).toEqual([[60, 60], [1000, 86400]]);
    expect(page).toContain('| Each IP address | 30 requests a minute |');
    expect(page).toContain('60 requests a minute');
    expect(page).toContain('1,000 requests a day');
  });

  it('never calls the API free in titles, descriptions or headings (WHA-12)', () => {
    for (const page of DOC_PAGES) {
      const headings = parseMarkdown(page.markdown).flatMap((b) => (b.type === 'heading' ? [inlineText(b.children)] : []));
      for (const text of [docTitle(page), page.description, ...headings]) expect(text, page.slug).not.toMatch(/\bfree\b/i);
    }
    expect(`${REFERENCE_META.title} ${REFERENCE_META.description}`).not.toMatch(/\bfree\b/i);
  });

  it('has exactly one h1 per page', () => {
    for (const page of DOC_PAGES) {
      expect(parseMarkdown(page.markdown).filter((b) => b.type === 'heading' && b.level === 1), page.slug).toHaveLength(1);
    }
  });
});

describe('docs pages on the server', () => {
  it.each(DOC_PAGES.map((p) => p.path))('%s answers 200 with its guide in the HTML', async (path) => {
    const page = DOC_PAGES.find((p) => p.path === path)!;
    const head = await resolvePageHead(path, noData);
    expect(head.status).toBe(200);
    expect(head.title).toBe(docTitle(page));
    expect(head.canonical).toBe(`https://www.whatcyber.com${path}`);
    expect(head.noindex).toBeFalsy();
    expect(head.body).toContain('<h1');
    expect(head.body).toContain('href="/docs/reference"');
  });

  it('lists every endpoint on the reference page', async () => {
    const head = await resolvePageHead('/docs/reference', noData);
    expect(head.status).toBe(200);
    for (const endpoint of ENDPOINTS) expect(head.body).toContain(`${endpoint.method} ${endpoint.path.replace(/&/g, '&amp;')}`);
  });

  it('answers 404 for an unknown docs page', async () => {
    const head = await resolvePageHead('/docs/not-a-page', noData);
    expect(head.status).toBe(404);
    expect(head.noindex).toBe(true);
  });
});
