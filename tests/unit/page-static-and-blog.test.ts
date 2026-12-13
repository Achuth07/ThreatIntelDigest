import { describe, expect, it, vi } from 'vitest';
import { resolvePageHead, type PageData } from '../../server/services/page-head';
import { portableTextToHtml } from '../../server/services/portable-text-html';
import { CARD_COVER, coverImageUrl } from '../../client/src/lib/cover-image';

const span = (text: string, marks: string[] = []) => ({ _type: 'span', text, marks });
const block = (text: string, extra: object = {}) => ({ _type: 'block', style: 'normal', children: [span(text)], ...extra });

describe('blog body HTML', () => {
  it('escapes text and keeps only safe links', () => {
    const html = portableTextToHtml([
      {
        _type: 'block',
        markDefs: [
          { _key: 'good', _type: 'link', href: 'https://example.com/a?b=1&c=2' },
          { _key: 'bad', _type: 'link', href: 'javascript:alert(1)' },
          { _key: 'other', _type: 'link', href: '//evil.example' },
        ],
        children: [span('<script>'), span('ok', ['strong', 'good']), span('no', ['bad']), span('away', ['other'])],
      },
    ]);
    expect(html).toBe('<p>&lt;script&gt;<a href="https://example.com/a?b=1&amp;c=2" rel="noopener"><strong>ok</strong></a>noaway</p>');
  });

  it('nests lists and closes them before the next paragraph', () => {
    const html = portableTextToHtml([
      block('one', { listItem: 'bullet', level: 1 }),
      block('inside', { listItem: 'number', level: 2 }),
      block('two', { listItem: 'bullet', level: 1 }),
      block('after'),
    ]);
    expect(html).toBe('<ul><li>one<ol><li>inside</li></ol></li><li>two</li></ul><p>after</p>');
  });

  it('keeps one h1 per page and writes tables', () => {
    const html = portableTextToHtml([
      block('Heading', { style: 'h1' }),
      { _type: 'table', rows: [{ cells: ['A'] }, { cells: ['<b>'] }] },
      { _type: 'mystery' },
    ]);
    expect(html).toBe('<h2>Heading</h2><table><tr><th>A</th></tr><tr><td>&lt;b&gt;</td></tr></table>');
  });
});

const data = (overrides: Partial<PageData>) => overrides as PageData;

describe('server copy of the blog and fixed pages', () => {
  it.each(['/about', '/contact', '/privacy', '/terms'])('%s has a heading without touching the database', async (path) => {
    const head = await resolvePageHead(path, data({}));
    expect(head.status).toBe(200);
    expect(head.body).toMatch(/<h1>[^<]+<\/h1>/);
  });

  it('lists the sources', async () => {
    const head = await resolvePageHead('/sources', data({ getSources: async () => [{ name: 'A & B', url: 'https://a.example/feed' }] }));
    expect(head.body).toContain('<a href="https://a.example/feed" rel="noopener nofollow">A &amp; B</a>');
  });

  it('links every post from the blog index', async () => {
    const listPosts = async () => [{ slug: 'first-post', title: 'First <post>', publishedAt: '2026-01-07T10:00:00Z', authorName: 'Sam' }];
    const head = await resolvePageHead('/blog', data({ listPosts }));
    expect(head.body).toContain('<a href="/blog/first-post">First &lt;post&gt;</a>');
    expect(head.body).toContain('2026-01-07, by Sam');
  });

  it('keeps the blog index tags when the CMS is down', async () => {
    const head = await resolvePageHead('/blog', data({ listPosts: vi.fn().mockRejectedValue(new Error('down')) }));
    expect(head.status).toBe(200);
    expect(head.title).toContain('Blog');
    expect(head.body).toBeUndefined();
  });

  it('writes a post with its body', async () => {
    const getPost = async () => ({ title: 'A post', body: [block('The text of the post.')], categories: ['CVE'] });
    const head = await resolvePageHead('/blog/a-post', data({ getPost }));
    expect(head.body).toContain('<h1>A post</h1>');
    expect(head.body).toContain('<p>The text of the post.</p>');
    expect(head.body).toContain('<span class="tag">CVE</span>');
  });
});

describe('blog cover images in the server copy', () => {
  const coverUrl = 'https://cdn.sanity.io/images/x/a.png?w=800&auto=format';

  it('fetches the first cover at once and escapes its address', async () => {
    const head = await resolvePageHead('/blog', data({ listPosts: async () => [{ slug: 'a', title: 'A "b"', coverUrl }, { slug: 'c', title: 'C', coverUrl: null }] }));
    expect(head.body?.match(/<img /g)).toHaveLength(1);
    expect(head.body).toContain('src="https://cdn.sanity.io/images/x/a.png?w=800&amp;auto=format" alt="A &quot;b&quot;" width="800" height="450" style="aspect-ratio:800/450" fetchpriority="high"');
  });

  it('sets the text in the fallback sized to match the web font', async () => {
    const head = await resolvePageHead('/blog', data({ listPosts: async () => [] }));
    expect(head.body).toContain("Inter,'Inter Fallback',system-ui");
  });

  it('asks for the same address as the app, in a modern format', () => {
    const calls: string[] = [];
    const builder = {
      width: (value: number) => (calls.push(`w=${value}`), builder),
      height: (value: number) => (calls.push(`h=${value}`), builder),
      auto: (value: 'format') => (calls.push(`auto=${value}`), builder),
      url: () => calls.join('&'),
    };
    expect(coverImageUrl(builder, CARD_COVER)).toBe('w=800&h=450&auto=format');
  });
});
