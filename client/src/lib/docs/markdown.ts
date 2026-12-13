// A small Markdown subset for the developer docs (WHA-71). The same parse feeds the React pages
// (components/docs/markdown-view.tsx) and the server-rendered copy (markdownToHtml), so crawlers
// and readers see the same text. Supported: #, ## and ### headings, paragraphs, - and 1. lists,
// fenced code (```lang), > notes, | tables |, `code`, **bold** and [links](url). Consecutive code
// blocks become one group, shown as tabs in the app (curl / Python / JavaScript).

export type Inline =
  | { type: 'text'; text: string }
  | { type: 'code'; text: string }
  | { type: 'strong'; children: Inline[] }
  | { type: 'link'; href: string; children: Inline[] };

export interface CodeSample { lang: string; label: string; code: string }

export type Block =
  | { type: 'heading'; level: 1 | 2 | 3; id: string; children: Inline[] }
  | { type: 'paragraph'; children: Inline[] }
  | { type: 'list'; ordered: boolean; items: Inline[][] }
  | { type: 'code'; samples: CodeSample[] }
  | { type: 'note'; children: Inline[][] }
  | { type: 'table'; head: Inline[][]; rows: Inline[][][] };

const LANG_LABELS: Record<string, string> = {
  bash: 'curl', sh: 'Shell', python: 'Python', js: 'JavaScript', javascript: 'JavaScript',
  ts: 'TypeScript', json: 'JSON', http: 'HTTP', text: 'Text',
};

export const slugify = (text: string) =>
  text.toLowerCase().replace(/`/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

export function parseInline(source: string): Inline[] {
  const out: Inline[] = [];
  let text = '';
  const flush = () => { if (text) { out.push({ type: 'text', text }); text = ''; } };
  let i = 0;
  while (i < source.length) {
    const rest = source.slice(i);
    let m: RegExpMatchArray | null;
    if ((m = rest.match(/^`([^`]+)`/))) {
      flush(); out.push({ type: 'code', text: m[1] }); i += m[0].length;
    } else if ((m = rest.match(/^\*\*(.+?)\*\*/))) {
      flush(); out.push({ type: 'strong', children: parseInline(m[1]) }); i += m[0].length;
    } else if ((m = rest.match(/^\[([^\]]+)\]\(([^)\s]+)\)/))) {
      flush(); out.push({ type: 'link', href: m[2], children: parseInline(m[1]) }); i += m[0].length;
    } else {
      text += source[i]; i += 1;
    }
  }
  flush();
  return out;
}

const tableCells = (line: string) => line.trim().replace(/^\||\|$/g, '').split('|').map(cell => parseInline(cell.trim()));

export function parseMarkdown(source: string): Block[] {
  const lines = source.replace(/\r\n/g, '\n').split('\n');
  const blocks: Block[] = [];
  let previousWasCode = false; // Fences separated only by blank lines form one group.
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) { i += 1; continue; }

    const fence = line.match(/^```(\w*)\s*$/);
    if (fence) {
      const body: string[] = [];
      i += 1;
      while (i < lines.length && !/^```\s*$/.test(lines[i])) { body.push(lines[i]); i += 1; }
      i += 1;
      const lang = fence[1] || 'text';
      const sample = { lang, label: LANG_LABELS[lang] ?? lang, code: body.join('\n') };
      const previous = blocks[blocks.length - 1];
      if (previousWasCode && previous?.type === 'code') previous.samples.push(sample);
      else blocks.push({ type: 'code', samples: [sample] });
      previousWasCode = true;
      continue;
    }
    previousWasCode = false;

    const heading = line.match(/^(#{1,3})\s+(.*)$/);
    if (heading) {
      const level = heading[1].length as 1 | 2 | 3;
      blocks.push({ type: 'heading', level, id: slugify(heading[2]), children: parseInline(heading[2]) });
      i += 1;
      continue;
    }

    if (/^>\s?/.test(line)) {
      const paras: string[][] = [[]];
      while (i < lines.length && /^>/.test(lines[i])) {
        const content = lines[i].replace(/^>\s?/, '');
        if (!content.trim()) paras.push([]); else paras[paras.length - 1].push(content);
        i += 1;
      }
      blocks.push({ type: 'note', children: paras.filter(p => p.length).map(p => parseInline(p.join(' '))) });
      continue;
    }

    if (/^\|/.test(line) && /^\|?\s*:?-{3,}/.test(lines[i + 1] ?? '')) {
      const head = tableCells(line);
      i += 2;
      const rows: Inline[][][] = [];
      while (i < lines.length && /^\|/.test(lines[i])) { rows.push(tableCells(lines[i])); i += 1; }
      blocks.push({ type: 'table', head, rows });
      continue;
    }

    const bullet = /^(\s*)(?:-|\d+\.)\s+/;
    if (bullet.test(line)) {
      const ordered = /^\s*\d+\./.test(line);
      const items: string[] = [];
      while (i < lines.length && (bullet.test(lines[i]) || (/^\s{2,}\S/.test(lines[i]) && items.length))) {
        if (bullet.test(lines[i])) items.push(lines[i].replace(bullet, ''));
        else items[items.length - 1] += ` ${lines[i].trim()}`;
        i += 1;
      }
      blocks.push({ type: 'list', ordered, items: items.map(parseInline) });
      continue;
    }

    const para: string[] = [];
    while (i < lines.length && lines[i].trim() && !/^(#{1,3}\s|```|>|\|)/.test(lines[i]) && !bullet.test(lines[i])) {
      para.push(lines[i].trim());
      i += 1;
    }
    blocks.push({ type: 'paragraph', children: parseInline(para.join(' ')) });
  }
  return blocks;
}

// --- Plain text and HTML (server-rendered copy) ---------------------------------------------

export const inlineText = (nodes: Inline[]): string =>
  nodes.map(n => (n.type === 'text' || n.type === 'code' ? n.text : inlineText(n.children))).join('');

const esc = (value: string) =>
  value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

// Only site paths, in-page anchors and https links are written as links.
export const safeHref = (href: string): string | null =>
  /^(\/(?!\/)|#|https:\/\/)/.test(href) ? href : null;

export function inlineHtml(nodes: Inline[]): string {
  return nodes.map(n => {
    if (n.type === 'text') return esc(n.text);
    if (n.type === 'code') return `<code>${esc(n.text)}</code>`;
    if (n.type === 'strong') return `<strong>${inlineHtml(n.children)}</strong>`;
    const href = safeHref(n.href);
    if (!href) return inlineHtml(n.children);
    const external = href.startsWith('https://') ? ' rel="noopener"' : '';
    return `<a href="${esc(href)}"${external}>${inlineHtml(n.children)}</a>`;
  }).join('');
}

export function blocksToHtml(blocks: Block[]): string {
  return blocks.map(block => {
    switch (block.type) {
      case 'heading': return `<h${block.level} id="${esc(block.id)}">${inlineHtml(block.children)}</h${block.level}>`;
      case 'paragraph': return `<p>${inlineHtml(block.children)}</p>`;
      case 'list': {
        const tag = block.ordered ? 'ol' : 'ul';
        return `<${tag}>${block.items.map(item => `<li>${inlineHtml(item)}</li>`).join('')}</${tag}>`;
      }
      case 'code': return block.samples.map(s => `<p><strong>${esc(s.label)}</strong></p><pre><code>${esc(s.code)}</code></pre>`).join('\n');
      case 'note': return `<blockquote>${block.children.map(p => `<p>${inlineHtml(p)}</p>`).join('')}</blockquote>`;
      case 'table': return `<table><thead><tr>${block.head.map(c => `<th>${inlineHtml(c)}</th>`).join('')}</tr></thead><tbody>${block.rows.map(r => `<tr>${r.map(c => `<td>${inlineHtml(c)}</td>`).join('')}</tr>`).join('')}</tbody></table>`;
    }
  }).join('\n');
}

export const markdownToHtml = (source: string) => blocksToHtml(parseMarkdown(source));
