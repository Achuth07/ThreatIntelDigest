import { ogImageForPath } from '@/lib/og-image';
import { Link, useRoute } from 'wouter';
import { useQuery } from '@tanstack/react-query';
import { Loader2 } from 'lucide-react';
import { AppShell } from '@/components/layout/app-shell';
import { VulnsSidebar } from '@/components/layout/sidebars/vulns-sidebar';
import { SEO } from '@/components/seo';
import { useSsrHandoff } from '@/lib/ssr-handoff';
import { cveUrl } from '@/lib/urls';
import {
  PATCH_TUESDAY_METHOD,
  PATCH_TUESDAY_PATH,
  formatDay,
  isMonthSlug,
  patchTuesdayAnswer,
  patchTuesdayCitation,
  patchTuesdayFaq,
  patchTuesdayMeta,
  patchTuesdayReportPath,
  pct,
  type PatchTuesdayReport,
  type PatchTuesdayRow,
} from '@/lib/patch-tuesday';
import NotFound from '@/pages/not-found';

const H2 = 'border-b border-slate-700 pb-2 text-lg font-bold text-slate-100';
const n = (value: number) => value.toLocaleString('en-US');

function Stat({ label, value }: { label: string; value: number | string }) {
  return (
    <div className="rounded-lg border border-slate-700 bg-slate-800/50 p-4">
      <div className="font-mono text-2xl font-bold text-slate-100">{typeof value === 'number' ? n(value) : value}</div>
      <div className="mt-1 text-xs text-slate-400">{label}</div>
    </div>
  );
}

function Rows({ rows }: { rows: PatchTuesdayRow[] }) {
  return (
    <div className="overflow-x-auto rounded-lg border border-slate-700">
      <table className="w-full text-left text-sm">
        <thead className="bg-slate-800/70 text-xs uppercase text-slate-400">
          <tr>
            <th className="p-3">CVE</th>
            <th className="p-3">Title</th>
            <th className="p-3">Severity</th>
            <th className="p-3">CVSS</th>
            <th className="p-3">CISA KEV</th>
            <th className="p-3">EPSS</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.cve} className="border-t border-slate-800 text-slate-300">
              <td className="p-3 font-mono"><Link href={cveUrl(r.cve)} className="text-whatcyber-teal hover:underline">{r.cve}</Link></td>
              <td className="p-3">{r.title}</td>
              <td className="p-3">{r.severity ?? 'Not stated'}</td>
              <td className="p-3">{r.cvss ?? '-'}</td>
              <td className="p-3">{r.inKev ? `Listed${r.kevAdded ? ` ${formatDay(r.kevAdded)}` : ''}` : 'Not listed'}</td>
              <td className="p-3">{pct(r.epss)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** /reports/patch-tuesday/:month: one month's Patch Tuesday report (WHA-27). */
export default function PatchTuesdayReportPage() {
  const [, params] = useRoute('/reports/patch-tuesday/:month');
  const month = params?.month ?? '';
  const valid = isMonthSlug(month);
  const { data, isLoading, isError } = useQuery<PatchTuesdayReport>({
    queryKey: ['/api/hubs/patch-tuesday-report', month],
    enabled: valid,
    queryFn: async () => {
      const res = await fetch(`/api/hubs/patch-tuesday-report/${month}`);
      if (!res.ok) throw new Error('Failed to load the report');
      return res.json();
    },
  });
  useSsrHandoff(!isLoading);

  if (!valid || isError) return <NotFound />;
  if (isLoading || !data) {
    return (
      <AppShell activeTab="vulnerabilities" sidebar={<VulnsSidebar />}>
        <div className="flex justify-center py-24">
          <Loader2 className="h-8 w-8 animate-spin text-whatcyber-teal" />
        </div>
      </AppShell>
    );
  }

  const meta = patchTuesdayMeta(data);
  const s = data.severity;
  return (
    <AppShell activeTab="vulnerabilities" sidebar={<VulnsSidebar />}>
      <SEO title={meta.title} description={meta.description} type="article" image={ogImageForPath(patchTuesdayReportPath(data.month))} />
      <div className="mx-auto max-w-5xl space-y-10 p-4 pb-20 lg:p-8">
        <div className="space-y-3">
          <p className="text-sm text-slate-500">
            <Link href="/" className="hover:text-slate-300">WhatCyber</Link> / <Link href={PATCH_TUESDAY_PATH} className="hover:text-slate-300">Patch Tuesday reports</Link>
          </p>
          <h1 className="text-2xl font-bold text-slate-100 lg:text-3xl">Patch Tuesday report: {data.label}</h1>
          <p className="max-w-3xl text-slate-300">{patchTuesdayAnswer(data)}</p>
          <p className="text-xs text-slate-500">Release date {formatDay(data.releaseDate)}. Snapshot built {formatDay(data.generatedAt.slice(0, 10))}.</p>
        </div>

        <section className="space-y-3">
          <h2 className={H2}>What was fixed</h2>
          <div className="grid gap-3 sm:grid-cols-3">
            <Stat label={`CVEs first released ${formatDay(data.releaseDate)}`} value={data.total} />
            <Stat label="in Microsoft products" value={data.microsoft} />
            <Stat label="in Azure Linux (tagged Mariner)" value={data.azureLinux} />
            <Stat label="flagged exploited by Microsoft" value={data.exploitedCount} />
            <Stat label="publicly disclosed" value={data.disclosedCount} />
            <Stat label="in the CISA KEV catalog" value={data.kevCount} />
          </div>
        </section>

        <section className="space-y-3">
          <h2 className={H2}>Severity of the Microsoft-product CVEs</h2>
          <div className="grid gap-3 sm:grid-cols-4">
            <Stat label="Critical" value={s.critical} />
            <Stat label="Important" value={s.important} />
            <Stat label="Moderate" value={s.moderate} />
            <Stat label="Low" value={s.low} />
          </div>
        </section>

        <section className="space-y-3">
          <h2 className={H2}>Impact type</h2>
          <ul className="grid gap-2 text-sm text-slate-300 sm:grid-cols-2">
            {data.impacts.map((i) => (
              <li key={i.label} className="flex justify-between rounded-md border border-slate-800 px-3 py-2">
                <span>{i.label}</span>
                <span className="font-mono text-slate-100">{n(i.count)}</span>
              </li>
            ))}
          </ul>
        </section>

        <section className="space-y-3">
          <h2 className={H2}>Flagged as exploited</h2>
          {data.exploited.length ? <Rows rows={data.exploited} /> : <p className="text-sm text-slate-400">Microsoft has flagged none of this month's CVEs as exploited.</p>}
        </section>

        {data.disclosed.length > 0 && (
          <section className="space-y-3">
            <h2 className={H2}>Publicly disclosed</h2>
            <Rows rows={data.disclosed} />
          </section>
        )}

        <section className="space-y-3">
          <h2 className={H2}>Highest EPSS</h2>
          <p className="max-w-3xl text-sm text-slate-400">
            {data.epss10} of the {n(data.epssKnown)} Microsoft-product CVEs with an EPSS score have an EPSS of 10% or more. The highest, excluding those already flagged as exploited:
          </p>
          <Rows rows={data.topEpss} />
        </section>

        <section className="space-y-4">
          <h2 className={H2}>Frequently asked questions</h2>
          {patchTuesdayFaq(data).map(({ question, answer }) => (
            <div key={question} className="space-y-1">
              <h3 className="font-semibold text-slate-100">{question}</h3>
              <p className="max-w-3xl text-sm text-slate-400">{answer}</p>
            </div>
          ))}
        </section>

        <section className="space-y-3">
          <h2 className={H2}>Method</h2>
          {PATCH_TUESDAY_METHOD.map((p) => (
            <p key={p} className="max-w-3xl text-sm text-slate-400">{p}</p>
          ))}
          <p className="max-w-3xl text-xs text-slate-500">Cite as: {patchTuesdayCitation(data)}</p>
        </section>

        <p className="text-sm text-slate-500">
          See also the <Link href="/cisa-kev" className="text-whatcyber-teal hover:underline">CISA KEV catalog</Link>, the{' '}
          <Link href="/reports/kev" className="text-whatcyber-teal hover:underline">monthly KEV reports</Link> and the{' '}
          <Link href="/tools/cve-prioritiser" className="text-whatcyber-teal hover:underline">CVE prioritiser</Link>.
        </p>
      </div>
    </AppShell>
  );
}
