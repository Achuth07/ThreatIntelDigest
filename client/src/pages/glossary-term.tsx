import { Link, useParams } from 'wouter';
import { AppShell } from '@/components/layout/app-shell';
import { VulnsSidebar } from '@/components/layout/sidebars/vulns-sidebar';
import { SEO } from '@/components/seo';
import { useSsrHandoff } from '@/lib/ssr-handoff';
import { GLOSSARY_PATH, findTerm, termHeading, termMeta, termPath } from '@/lib/glossary';
import NotFound from '@/pages/not-found';

/** /glossary/:slug: one term (WHA-25). */
export default function GlossaryTermPage() {
  const { slug } = useParams<{ slug: string }>();
  const term = findTerm(slug ?? '');
  useSsrHandoff(true);

  if (!term) return <NotFound />;

  return (
    <AppShell activeTab="vulnerabilities" sidebar={<VulnsSidebar />}>
      <SEO {...termMeta(term)} />
      <article className="mx-auto max-w-3xl space-y-8 p-4 pb-20 lg:p-8">
        <div className="space-y-4">
          <nav className="text-sm text-slate-500" aria-label="Breadcrumb">
            <Link href={GLOSSARY_PATH} className="hover:text-whatcyber-teal">Glossary</Link> / {term.term}
          </nav>
          <h1 className="text-2xl font-bold text-slate-100 lg:text-3xl">{termHeading(term)}</h1>
          <p className="text-lg text-slate-300">{term.definition}</p>
        </div>

        <section className="space-y-3">
          <h2 className="border-b border-slate-700 pb-2 text-lg font-bold text-slate-100">Why it matters</h2>
          <p className="text-slate-400">{term.why}</p>
          {term.details.map((p) => (
            <p key={p} className="text-slate-400">{p}</p>
          ))}
        </section>

        <section className="space-y-3">
          <h2 className="border-b border-slate-700 pb-2 text-lg font-bold text-slate-100">See it on WhatCyber</h2>
          <ul className="space-y-1">
            {term.links.map((l) => (
              <li key={l.href}>
                <Link href={l.href} className="text-whatcyber-teal hover:underline">{l.label}</Link>
              </li>
            ))}
          </ul>
        </section>

        <section className="space-y-3">
          <h2 className="border-b border-slate-700 pb-2 text-lg font-bold text-slate-100">Related terms</h2>
          <ul className="flex flex-wrap gap-2">
            {term.related.map((r) => (
              <li key={r}>
                <Link href={termPath(r)} className="inline-block rounded-full border border-slate-600 px-3 py-1 text-sm text-slate-300 hover:border-whatcyber-teal/60">
                  {findTerm(r)?.term}
                </Link>
              </li>
            ))}
          </ul>
        </section>
      </article>
    </AppShell>
  );
}
