import { ogImageForPath } from '@/lib/og-image';
import { useMemo } from 'react';
import { Link, useParams } from 'wouter';
import { AppShell } from '@/components/layout/app-shell';
import { VulnsSidebar } from '@/components/layout/sidebars/vulns-sidebar';
import { MarkdownView } from '@/components/docs/markdown-view';
import { SEO } from '@/components/seo';
import { useSsrHandoff } from '@/lib/ssr-handoff';
import { GUIDES, GUIDES_PATH, GUIDE_AUTHOR, authorPath, findGuide, formatDay, guideMeta, guidePath } from '@/lib/guides';
import { parseMarkdown } from '@/lib/docs/markdown';
import NotFound from '@/pages/not-found';

/** /guides/:slug: one guide, with its byline (WHA-26). */
export default function GuidePage() {
  const { slug } = useParams<{ slug: string }>();
  const guide = findGuide(slug);
  const blocks = useMemo(() => (guide ? parseMarkdown(guide.markdown) : []), [guide]);
  useSsrHandoff(true);
  if (!guide) return <NotFound />;

  const meta = guideMeta(guide);
  const others = GUIDES.filter((g) => g.slug !== guide.slug);
  // The first block is the h1: the byline goes straight under it.
  const [first, ...rest] = blocks;

  return (
    <AppShell activeTab="vulnerabilities" sidebar={<VulnsSidebar />}>
      <SEO title={meta.title} description={meta.description} type="article" image={ogImageForPath(guidePath(guide.slug))} />
      <article className="mx-auto max-w-3xl space-y-6 p-4 pb-20 lg:p-8">
        <p className="text-sm text-slate-500">
          <Link href="/" className="hover:text-slate-300">WhatCyber</Link> / <Link href={GUIDES_PATH} className="hover:text-slate-300">Guides</Link>
        </p>
        {first ? <MarkdownView blocks={[first]} /> : null}
        <p className="text-sm text-slate-400">
          By <Link href={authorPath(GUIDE_AUTHOR.slug)} className="font-semibold text-slate-200 hover:underline">{GUIDE_AUTHOR.name}</Link>, {GUIDE_AUTHOR.jobTitle}. Published {formatDay(guide.published)}
          {guide.updated !== guide.published ? `, updated ${formatDay(guide.updated)}` : ''}.
        </p>
        <MarkdownView blocks={rest} />
        <section className="space-y-2 border-t border-slate-800 pt-6">
          <h2 className="text-lg font-semibold text-slate-100">About the author</h2>
          <p className="text-sm leading-6 text-slate-400">
            {GUIDE_AUTHOR.bio}{' '}
            <Link href={authorPath(GUIDE_AUTHOR.slug)} className="text-whatcyber-teal hover:underline">More about {GUIDE_AUTHOR.name}</Link>.
          </p>
        </section>
        {others.length > 0 && (
          <section className="space-y-2">
            <h2 className="text-lg font-semibold text-slate-100">More guides</h2>
            <ul className="list-disc space-y-1 pl-6 text-sm">
              {others.map((g) => (
                <li key={g.slug}><Link href={guidePath(g.slug)} className="text-whatcyber-teal hover:underline">{g.title}</Link></li>
              ))}
            </ul>
          </section>
        )}
      </article>
    </AppShell>
  );
}
