import { ogImageForPath } from '@/lib/og-image';
import { Link } from 'wouter';
import { useQuery } from '@tanstack/react-query';
import { Loader2 } from 'lucide-react';
import { AppShell } from '@/components/layout/app-shell';
import { VulnsSidebar } from '@/components/layout/sidebars/vulns-sidebar';
import { SEO } from '@/components/seo';
import { STATIC_PAGE_META } from '@/lib/page-meta';
import { useSsrHandoff } from '@/lib/ssr-handoff';
import { KEV_REPORTS_ANSWER, KEV_REPORT_METHOD, KEV_REPORT_PATH, reportPath } from '@/lib/kev-report';
import type { KevReportIndexRow } from '../../../server/services/kev-report';

/** /reports/kev: every monthly CISA KEV report (WHA-30). */
export default function KevReportsPage() {
  const { data, isLoading, isError } = useQuery<KevReportIndexRow[]>({
    queryKey: ['/api/hubs/kev-reports'],
    queryFn: async () => {
      const res = await fetch('/api/hubs/kev-reports');
      if (!res.ok) throw new Error('Failed to load the reports');
      return res.json();
    },
  });

  // The server-written copy stays until the app has its own data.
  useSsrHandoff(!isLoading);

  return (
    <AppShell activeTab="vulnerabilities" sidebar={<VulnsSidebar />}>
      <SEO {...STATIC_PAGE_META[KEV_REPORT_PATH]} image={ogImageForPath(KEV_REPORT_PATH)} />
      <div className="mx-auto max-w-5xl space-y-10 p-4 pb-20 lg:p-8">
        <div className="space-y-3">
          <h1 className="text-2xl font-bold text-slate-100 lg:text-3xl">CISA KEV monthly reports</h1>
          <p className="max-w-3xl text-slate-400">{KEV_REPORTS_ANSWER}</p>
        </div>

        {isLoading && (
          <div className="flex justify-center py-16">
            <Loader2 className="h-8 w-8 animate-spin text-whatcyber-teal" />
          </div>
        )}
        {isError && <p className="text-sm text-red-400">Could not load the reports. Try again in a moment.</p>}

        {data && (
          <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {data.map((row) => (
              <li key={row.month}>
                <Link href={reportPath(row.month)} className="block rounded-lg border border-slate-700 bg-slate-800/50 p-4 transition-colors hover:border-whatcyber-teal/60">
                  <div className="font-semibold text-slate-100">{row.label}</div>
                  <div className="mt-2 font-mono text-2xl font-bold text-slate-100">{row.total}</div>
                  <div className="text-xs text-slate-400">vulnerabilities added</div>
                  <div className="mt-2 text-xs text-slate-500">
                    {row.ransomware} marked as used in ransomware
                    {row.medianDays !== null && `, median ${Math.round(row.medianDays)} days from CVE publication to listing`}
                  </div>
                </Link>
              </li>
            ))}
          </ul>
        )}

        <section aria-labelledby="kev-method" className="space-y-3">
          <h2 id="kev-method" className="border-b border-slate-700 pb-2 text-lg font-bold text-slate-100">Method</h2>
          {KEV_REPORT_METHOD.map((p) => (
            <p key={p} className="max-w-3xl text-sm text-slate-400">{p}</p>
          ))}
        </section>
      </div>
    </AppShell>
  );
}
