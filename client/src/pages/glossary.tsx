import { Link } from 'wouter';
import { AppShell } from '@/components/layout/app-shell';
import { VulnsSidebar } from '@/components/layout/sidebars/vulns-sidebar';
import { SEO } from '@/components/seo';
import { STATIC_PAGE_META } from '@/lib/page-meta';
import { useSsrHandoff } from '@/lib/ssr-handoff';
import { GLOSSARY, GLOSSARY_INTRO, GLOSSARY_PATH, GLOSSARY_TOPICS, termHeading, termPath } from '@/lib/glossary';

/** /glossary: every term, grouped by topic (WHA-25). */
export default function GlossaryPage() {
  useSsrHandoff(true);

  return (
    <AppShell activeTab="vulnerabilities" sidebar={<VulnsSidebar />}>
      <SEO {...STATIC_PAGE_META[GLOSSARY_PATH]} />
      <div className="mx-auto max-w-5xl space-y-10 p-4 pb-20 lg:p-8">
        <div className="space-y-3">
          <h1 className="text-2xl font-bold text-slate-100 lg:text-3xl">Cybersecurity glossary</h1>
          <p className="max-w-3xl text-slate-400">{GLOSSARY_INTRO}</p>
        </div>

        {GLOSSARY_TOPICS.map((topic) => (
          <section key={topic} className="space-y-3">
            <h2 className="border-b border-slate-700 pb-2 text-lg font-bold text-slate-100">{topic}</h2>
            <ul className="grid gap-3 sm:grid-cols-2">
              {GLOSSARY.filter((t) => t.topic === topic).map((t) => (
                <li key={t.slug}>
                  <Link href={termPath(t.slug)} className="block h-full rounded-lg border border-slate-700 bg-slate-800/50 p-4 transition-colors hover:border-whatcyber-teal/60">
                    <div className="font-semibold text-slate-100">{termHeading(t)}</div>
                    <p className="mt-1 line-clamp-3 text-sm text-slate-400">{t.definition}</p>
                  </Link>
                </li>
              ))}
            </ul>
          </section>
        ))}
      </div>
    </AppShell>
  );
}
