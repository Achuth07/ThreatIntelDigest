import { useMemo } from 'react';
import { docTitle } from '@/lib/docs/meta';
import { Link, useParams } from 'wouter';
import { ArrowLeft, ArrowRight } from 'lucide-react';
import { AppShell } from '@/components/layout/app-shell';
import { DocsSidebar } from '@/components/layout/sidebars/docs-sidebar';
import { MarkdownView } from '@/components/docs/markdown-view';
import { SEO } from '@/components/seo';
import { useSsrHandoff } from '@/lib/ssr-handoff';
import { DOC_PAGES } from '@/lib/docs/content';
import { inlineText, parseMarkdown } from '@/lib/docs/markdown';
import NotFound from '@/pages/not-found';

/** /docs and /docs/:slug: the developer guides (WHA-71). Content lives in docs/api/*.md. */
export default function DocsPage() {
  const params = useParams<{ slug?: string }>();
  const slug = params.slug ?? 'index';
  const index = DOC_PAGES.findIndex((page) => page.slug === slug);
  const page = DOC_PAGES[index];
  const blocks = useMemo(() => (page ? parseMarkdown(page.markdown) : []), [page]);
  useSsrHandoff(true);

  if (!page) return <NotFound />;

  const toc = blocks.flatMap((block) => (block.type === 'heading' && block.level === 2 ? [{ id: block.id, text: inlineText(block.children) }] : []));
  const previous = DOC_PAGES[index - 1];
  const next = DOC_PAGES[index + 1];

  return (
    <AppShell activeTab="developers" sidebar={<DocsSidebar />}>
      <SEO title={docTitle(page)} description={page.description} type="article" />
      <div className="mx-auto flex max-w-6xl gap-10 p-4 pb-20 lg:p-8">
        <article className="min-w-0 max-w-3xl flex-1">
          <p className="eyebrow mb-3 text-whatcyber-teal">Developers</p>
          <MarkdownView blocks={blocks} />
          <nav className="mt-14 flex justify-between gap-4 border-t border-slate-800 pt-6 text-sm" aria-label="Guides">
            {previous ? (
              <Link href={previous.path} className="flex items-center gap-2 text-slate-400 hover:text-slate-100">
                <ArrowLeft className="h-4 w-4" /> {previous.nav}
              </Link>
            ) : <span />}
            {next ? (
              <Link href={next.path} className="flex items-center gap-2 text-slate-400 hover:text-slate-100">
                {next.nav} <ArrowRight className="h-4 w-4" />
              </Link>
            ) : (
              <Link href="/docs/reference" className="flex items-center gap-2 text-slate-400 hover:text-slate-100">
                API reference <ArrowRight className="h-4 w-4" />
              </Link>
            )}
          </nav>
        </article>
        {toc.length > 1 && (
          <aside className="sticky top-24 hidden h-fit w-56 shrink-0 xl:block" aria-label="On this page">
            <p className="eyebrow mb-3">On this page</p>
            <ul className="space-y-2 border-l border-slate-800 text-sm">
              {toc.map((item) => (
                <li key={item.id}>
                  <a href={`#${item.id}`} className="-ml-px block border-l border-transparent pl-3 text-slate-400 hover:border-slate-400 hover:text-slate-100">
                    {item.text}
                  </a>
                </li>
              ))}
            </ul>
          </aside>
        )}
      </div>
    </AppShell>
  );
}
