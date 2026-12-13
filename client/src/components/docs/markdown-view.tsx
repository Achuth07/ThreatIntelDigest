import { useState, type ReactNode } from 'react';
import { Link } from 'wouter';
import { Check, Copy, Info } from 'lucide-react';
import { safeHref, type Block, type CodeSample, type Inline } from '@/lib/docs/markdown';

/** Renders the docs Markdown subset (lib/docs/markdown.ts) with the app's styles. */

function InlineNodes({ nodes }: { nodes: Inline[] }) {
  return (
    <>
      {nodes.map((node, index) => {
        if (node.type === 'text') return <span key={index}>{node.text}</span>;
        if (node.type === 'code') {
          return (
            <code key={index} className="rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[0.85em] text-slate-100">
              {node.text}
            </code>
          );
        }
        if (node.type === 'strong') return <strong key={index} className="font-semibold text-slate-100"><InlineNodes nodes={node.children} /></strong>;
        const href = safeHref(node.href);
        const children = <InlineNodes nodes={node.children} />;
        if (!href) return <span key={index}>{children}</span>;
        const className = 'text-whatcyber-teal underline-offset-2 hover:underline';
        return href.startsWith('/') ? (
          <Link key={index} href={href} className={className}>{children}</Link>
        ) : (
          <a key={index} href={href} className={className} target={href.startsWith('#') ? undefined : '_blank'} rel="noopener noreferrer">{children}</a>
        );
      })}
    </>
  );
}

function CopyButton({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      onClick={() => {
        void navigator.clipboard?.writeText(text).then(() => {
          setCopied(true);
          setTimeout(() => setCopied(false), 1500);
        });
      }}
      className="flex items-center gap-1 rounded px-2 py-1 text-xs text-slate-400 hover:bg-slate-800 hover:text-slate-100"
      aria-label={copied ? 'Copied' : 'Copy code'}
    >
      {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
      {copied ? 'Copied' : 'Copy'}
    </button>
  );
}

// The chosen language sticks across code groups on the page (and across pages in the session).
let preferredLabel: string | null = null;

function CodeGroup({ samples }: { samples: CodeSample[] }) {
  const initial = Math.max(0, samples.findIndex((sample) => sample.label === preferredLabel));
  const [active, setActive] = useState(initial);
  const sample = samples[active] ?? samples[0];
  return (
    <div className="overflow-hidden rounded-lg border border-slate-800 bg-slate-950">
      <div className="flex items-center justify-between border-b border-slate-800 px-2">
        <div role="tablist" aria-label="Code language" className="flex">
          {samples.map((s, index) => (
            <button
              key={s.label + index}
              type="button"
              role="tab"
              aria-selected={index === active}
              onClick={() => {
                setActive(index);
                preferredLabel = s.label;
              }}
              className={`px-3 py-2 text-xs font-medium transition-colors ${
                index === active ? 'border-b-2 border-whatcyber-teal text-slate-100' : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              {s.label}
            </button>
          ))}
        </div>
        <CopyButton text={sample.code} />
      </div>
      <pre className="overflow-x-auto p-4 text-[13px] leading-relaxed text-slate-200">
        <code className="font-mono">{sample.code}</code>
      </pre>
    </div>
  );
}

const headingClass = {
  1: 'text-3xl font-bold text-slate-100',
  2: 'mt-10 scroll-mt-24 border-t border-slate-800 pt-8 text-xl font-semibold text-slate-100',
  3: 'mt-6 scroll-mt-24 text-base font-semibold text-slate-100',
} as const;

export function MarkdownView({ blocks }: { blocks: Block[] }) {
  return (
    <div className="space-y-4 text-[15px] leading-7 text-slate-300">
      {blocks.map((block, index): ReactNode => {
        switch (block.type) {
          case 'heading': {
            const Tag = `h${block.level}` as 'h1' | 'h2' | 'h3';
            return (
              <Tag key={index} id={block.id} className={headingClass[block.level]}>
                <InlineNodes nodes={block.children} />
              </Tag>
            );
          }
          case 'paragraph':
            return <p key={index}><InlineNodes nodes={block.children} /></p>;
          case 'list': {
            const Tag = block.ordered ? 'ol' : 'ul';
            return (
              <Tag key={index} className={`space-y-1.5 pl-6 ${block.ordered ? 'list-decimal' : 'list-disc'} marker:text-slate-500`}>
                {block.items.map((item, i) => <li key={i}><InlineNodes nodes={item} /></li>)}
              </Tag>
            );
          }
          case 'code':
            return <CodeGroup key={index} samples={block.samples} />;
          case 'note':
            return (
              <div key={index} className="flex gap-3 rounded-lg border border-whatcyber-teal/30 bg-whatcyber-teal/5 p-4">
                <Info className="mt-1 h-4 w-4 shrink-0 text-whatcyber-teal" aria-hidden="true" />
                <div className="space-y-2">
                  {block.children.map((paragraph, i) => <p key={i}><InlineNodes nodes={paragraph} /></p>)}
                </div>
              </div>
            );
          case 'table':
            return (
              <div key={index} className="overflow-x-auto rounded-lg border border-slate-800">
                <table className="w-full text-left text-sm">
                  <thead className="bg-slate-900 text-slate-200">
                    <tr>{block.head.map((cell, i) => <th key={i} className="px-3 py-2 font-semibold"><InlineNodes nodes={cell} /></th>)}</tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800">
                    {block.rows.map((row, r) => (
                      <tr key={r}>{row.map((cell, c) => <td key={c} className="px-3 py-2 align-top"><InlineNodes nodes={cell} /></td>)}</tr>
                    ))}
                  </tbody>
                </table>
              </div>
            );
        }
      })}
    </div>
  );
}
