/**
 * Turns a blog post's CMS body (Sanity Portable Text) into plain HTML for the server-rendered copy
 * (WHA-17). Covers what the post page renders: headings, paragraphs, quotes, bullet and numbered
 * lists, bold, italic, code, links, images and tables. Everything is escaped, and only http(s) or
 * same-site links become links. Unknown block types are left out.
 */

export interface PortableBlock {
  _type: string;
  style?: string;
  listItem?: string;
  level?: number;
  children?: { _type?: string; text?: string; marks?: string[] }[];
  markDefs?: { _key: string; _type: string; href?: string }[];
  /** Image blocks: the file's address (resolved by the query), alt text and caption. */
  url?: string;
  alt?: string;
  caption?: string;
  /** Table blocks. */
  rows?: { cells?: string[] }[];
}

const esc = (value: unknown) =>
  String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

const DECORATORS: Record<string, string> = { strong: 'strong', em: 'em', code: 'code' };

function inline(block: PortableBlock): string {
  return (block.children ?? [])
    .map((span) => {
      let html = esc(span.text).replace(/\n/g, '<br>');
      for (const mark of span.marks ?? []) {
        const tag = DECORATORS[mark];
        if (tag) {
          html = `<${tag}>${html}</${tag}>`;
          continue;
        }
        const def = block.markDefs?.find((entry) => entry._key === mark);
        const href = def?._type === 'link' ? String(def.href ?? '').trim() : '';
        // "//host" is another site, not a path on this one.
        if (/^https?:\/\//i.test(href) || /^\/(?!\/)/.test(href)) {
          html = `<a href="${esc(href)}"${href.startsWith('/') ? '' : ' rel="noopener"'}>${html}</a>`;
        }
      }
      return html;
    })
    .join('');
}

function textBlock(block: PortableBlock): string {
  const content = inline(block);
  if (!content.trim()) return '';
  // The page has one h1, its title, so an h1 inside the body steps down.
  const style = block.style === 'h1' ? 'h2' : block.style;
  if (style === 'h2' || style === 'h3' || style === 'h4' || style === 'blockquote') return `<${style}>${content}</${style}>`;
  return `<p>${content}</p>`;
}

function otherBlock(block: PortableBlock): string {
  if (block._type === 'image' && /^https:\/\//i.test(block.url ?? '')) {
    const caption = block.caption ? `<figcaption>${esc(block.caption)}</figcaption>` : '';
    return `<figure><img src="${esc(block.url)}?w=800&auto=format" alt="${esc(block.alt)}" loading="lazy" style="max-width:100%">${caption}</figure>`;
  }
  if (block._type === 'table' && block.rows?.length) {
    const rows = block.rows.map((row, index) => {
      const cell = index === 0 ? 'th' : 'td';
      return `<tr>${(row.cells ?? []).map((value) => `<${cell}>${esc(value)}</${cell}>`).join('')}</tr>`;
    });
    return `<table>${rows.join('')}</table>`;
  }
  return '';
}

export function portableTextToHtml(blocks: PortableBlock[] | null | undefined): string {
  const out: string[] = [];
  // Open lists, outermost first. Each has one open <li>, so a deeper list nests inside it.
  const open: string[] = [];
  const closeTo = (depth: number) => {
    while (open.length > depth) out.push(`</li></${open.pop()}>`);
  };

  for (const block of blocks ?? []) {
    if (block._type !== 'block' || !block.listItem) {
      closeTo(0);
      out.push(block._type === 'block' ? textBlock(block) : otherBlock(block));
      continue;
    }
    const tag = block.listItem === 'number' ? 'ol' : 'ul';
    const depth = Math.max(1, block.level ?? 1);
    closeTo(depth);
    if (open.length === depth && open[depth - 1] !== tag) closeTo(depth - 1);
    if (open.length === depth) out.push('</li><li>');
    while (open.length < depth) {
      open.push(tag);
      out.push(`<${tag}><li>`);
    }
    out.push(inline(block));
  }
  closeTo(0);
  return out.join('');
}
