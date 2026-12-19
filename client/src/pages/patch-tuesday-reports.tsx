import { ogImageForPath } from '@/lib/og-image';
import { Link } from 'wouter';
import { useQuery } from '@tanstack/react-query';
import { Loader2 } from 'lucide-react';
import { AppShell } from '@/components/layout/app-shell';
import { VulnsSidebar } from '@/components/layout/sidebars/vulns-sidebar';
import { SEO } from '@/components/seo';
import { STATIC_PAGE_META } from '@/lib/page-meta';
import { useSsrHandoff } from '@/lib/ssr-handoff';
import { PATCH_TUESDAY_ANSWER, PATCH_TUESDAY_METHOD, PATCH_TUESDAY_PATH, patchTuesdayReportPath, type PatchTuesdayIndexRow } from '@/lib/patch-tuesday';

/** /reports/patch-tuesday: every monthly Patch Tuesday report (WHA-27). */
export default function PatchTuesdayReportsPage() {
  const { data, isLoading, isError } = useQuery<PatchTuesdayIndexRow[]>({
    queryKey: ['/api/hubs/patch-tuesday-reports'],
    queryFn: async () => {
      const res = await fetch('/api/hubs/patch-tuesday-reports');
      if (!res.ok) throw new Error('Failed to load the reports');
      return res.json();
    },
  });
  useSsrHandoff(!isLoading);

  return (
    <AppShell activeTab="vulnerabilities" sidebar={<VulnsSidebar />}>
      <SEO {...STATIC_PAGE_META[PATCH_TUESDAY_PATH]} image={ogImageForPath(PATCH_TUESDAY_PATH)} />
      <div className="mx-auto max-w-5xl space-y-10 p-4 pb-20 lg:p-8">
        <div className="space-y-3">
          <h1 className="text-2xl font-bold text-slate-100 lg:text-3xl">Patch Tuesday reports</h1>
          <p className="max-w-3xl text-slate-400">{PATCH_TUESDAY_ANSWER}</p>
        </div>
        {isLoading && (
          <div className="flex justify-center py-16">
            <Loader2 className="h-8 w-8 animate-spin text-whatcyber-teal" />
          </div>
        )}
        {isError && <p className="text-sm text-red-400">Could not load the reports. Try again in a moment.</p>}
        {data && data.length === 0 && <p className="text-sm text-slate-400">The first report appears after the next Patch Tuesday.</p>}
        {data && data.length > 0 && (
          <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {data.map((row) => (
              <li key={row.month}>
                <Link href={patchTuesdayReportPath(row.month)} className="block rounded-lg border border-slate-700 bg-slate-800/50 p-4 transition-colors hover:border-whatcyber-teal/60">
                  <div className="font-semibold text-slate-100">{row.label}</div>
                  <div className="mt-2 font-mono text-2xl font-bold text-slate-100">{row.total.toLocaleString('en-US')}</div>
                  <div className="text-xs text-slate-400">CVEs fixed</div>
                  <div className="mt-2 text-xs text-slate-500">
                    {row.microsoft.toLocaleString('en-US')} Microsoft products, {row.azureLinux.toLocaleString('en-US')} Azure Linux, {row.exploitedCount} flagged as exploited
                  </div>
                </Link>
              </li>
            ))}
          </ul>
        )}
        <section aria-labelledby="pt-method" className="space-y-3">
          <h2 id="pt-method" className="border-b border-slate-700 pb-2 text-lg font-bold text-slate-100">Method</h2>
          {PATCH_TUESDAY_METHOD.map((p) => (
            <p key={p} className="max-w-3xl text-sm text-slate-400">{p}</p>
          ))}
        </section>
      </div>
    </AppShell>
  );
}
