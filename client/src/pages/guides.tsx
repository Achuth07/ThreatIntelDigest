import { Link } from 'wouter';
import { AppShell } from '@/components/layout/app-shell';
import { VulnsSidebar } from '@/components/layout/sidebars/vulns-sidebar';
import { SEO } from '@/components/seo';
import { STATIC_PAGE_META } from '@/lib/page-meta';
import { useSsrHandoff } from '@/lib/ssr-handoff';
import { GUIDES, GUIDES_INTRO, GUIDES_PATH, formatDay, guidePath } from '@/lib/guides';

/** /guides: the long-form guides (WHA-26). */
export default function GuidesPage() {
  useSsrHandoff(true);
  return (
    <AppShell activeTab="vulnerabilities" sidebar={<VulnsSidebar />}>
      <SEO {...STATIC_PAGE_META[GUIDES_PATH]} />
      <div className="mx-auto max-w-4xl space-y-8 p-4 pb-20 lg:p-8">
        <div className="space-y-3">
          <h1 className="text-2xl font-bold text-slate-100 lg:text-3xl">Guides</h1>
          <p className="max-w-3xl text-slate-400">{GUIDES_INTRO}</p>
        </div>
        <ul className="space-y-4">
          {GUIDES.map((g) => (
            <li key={g.slug}>
              <Link href={guidePath(g.slug)} className="block rounded-lg border border-slate-700 bg-slate-800/50 p-5 transition-colors hover:border-whatcyber-teal/60">
                <h2 className="text-lg font-semibold text-slate-100">{g.title}</h2>
                <p className="mt-2 text-sm text-slate-400">{g.description}</p>
                <p className="mt-3 text-xs text-slate-500">Updated {formatDay(g.updated)}</p>
              </Link>
            </li>
          ))}
        </ul>
      </div>
    </AppShell>
  );
}
