import { ogImageForPath } from '@/lib/og-image';
import { useMemo, useState } from 'react';
import { Link, useRoute } from 'wouter';
import { useQuery } from '@tanstack/react-query';
import { Download, Link2, Loader2 } from 'lucide-react';
import { AppShell } from '@/components/layout/app-shell';
import { VulnsSidebar } from '@/components/layout/sidebars/vulns-sidebar';
import { SEO } from '@/components/seo';
import { Button } from '@/components/ui/button';
import { useSsrHandoff } from '@/lib/ssr-handoff';
import { cveUrl } from '@/lib/urls';
import {
  KEV_REPORT_FIRST_MONTH,
  KEV_REPORT_METHOD,
  KEV_REPORT_PATH,
  SHORT_DEADLINE_DAYS,
  isMonthSlug,
  kevReportCitation,
  lastCompleteMonth,
  monthLabel,
  reportCsv,
  reportMeta,
  reportPath,
  shiftMonth,
  type KevReport,
} from '@/lib/kev-report';
import { kevReportCharts } from '@/lib/kev-report-charts';

/** Markup built by our own chart code from numbers and escaped labels. */
function Chart({ svg }: { svg: string }) {
  return <div className="kev-chart" dangerouslySetInnerHTML={{ __html: svg }} />;
}

const H2 = 'border-b border-slate-700 pb-2 text-lg font-bold text-slate-100';

export default function KevReportPage() {
  const [, params] = useRoute('/reports/kev/:month');
  const month = params?.month ?? '';
  const valid = isMonthSlug(month);
  const [copied, setCopied] = useState(false);

  const { data, isLoading, isError } = useQuery<KevReport>({
    queryKey: ['/api/hubs/kev-report', month],
    enabled: valid,
    queryFn: async () => {
      const res = await fetch(`/api/hubs/kev-report/${month}`);
      if (!res.ok) throw new Error('Failed to load the report');
      return res.json();
    },
  });

  // The server-written copy stays until the app has its own data.
  useSsrHandoff(!isLoading);

  const charts = useMemo(() => (data ? kevReportCharts(data) : null), [data]);

  const exportCsv = () => {
    if (!data) return;
    const blob = new Blob([reportCsv(data.entries)], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `cisa-kev-${data.month}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const copyCitation = async () => {
    if (!data) return;
    try {
      await navigator.clipboard.writeText(kevReportCitation(data));
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      /* clipboard can be blocked; nothing to do */
    }
  };

  const prev = valid ? shiftMonth(month, -1) : '';
  const next = valid ? shiftMonth(month, 1) : '';
  const hasPrev = valid && prev >= KEV_REPORT_FIRST_MONTH;
  const hasNext = valid && next <= lastCompleteMonth(new Date());

  return (
    <AppShell activeTab="vulnerabilities" sidebar={<VulnsSidebar />}>
      {data && <SEO {...reportMeta(data)} image={ogImageForPath(reportPath(data.month))} />}
      <div className="mx-auto max-w-5xl space-y-10 p-4 pb-20 lg:p-8">
        <div className="space-y-2">
          <p className="text-sm text-slate-500">
            <Link href="/" className="hover:text-slate-300">WhatCyber</Link> /{' '}
            <Link href={KEV_REPORT_PATH} className="hover:text-slate-300">KEV reports</Link> / {valid ? monthLabel(month) : 'Not found'}
          </p>
          <h1 className="text-2xl font-bold text-slate-100 lg:text-3xl">CISA KEV report: {valid ? monthLabel(month) : 'not found'}</h1>
        </div>

        {isLoading && (
          <div className="flex justify-center py-20">
            <Loader2 className="h-8 w-8 animate-spin text-whatcyber-teal" />
          </div>
        )}
        {(isError || !valid) && (
          <p className="text-sm text-slate-400">
            There is no report for this month.{' '}
            <Link href={KEV_REPORT_PATH} className="text-whatcyber-teal hover:underline">See all KEV reports</Link>.
          </p>
        )}

        {data && charts && (
          <>
            <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              {[
                { label: `Added in ${data.label}`, value: data.total.toLocaleString('en-US') },
                { label: data.previousTotal === null ? 'Change on last month' : `Change on ${monthLabel(shiftMonth(data.month, -1))}`, value: data.previousTotal === null ? '–' : `${data.total - data.previousTotal > 0 ? '+' : ''}${data.total - data.previousTotal}` },
                { label: 'Marked as used in ransomware', value: String(data.ransomware.count) },
                { label: 'Median days to KEV', value: data.timing.median === null ? '–' : String(Math.round(data.timing.median)) },
              ].map((tile) => (
                <div key={tile.label} className="rounded-lg border border-slate-700 bg-slate-800/50 p-3">
                  <dt className="text-xs text-slate-500">{tile.label}</dt>
                  <dd className="font-mono text-2xl font-bold text-slate-100">{tile.value}</dd>
                </div>
              ))}
            </dl>

            <section aria-labelledby="findings" className="space-y-3">
              <h2 id="findings" className={H2}>Key findings</h2>
              <ul className="max-w-3xl list-disc space-y-2 pl-5 text-slate-300">
                {data.findings.map((finding) => (
                  <li key={finding}>{finding}</li>
                ))}
              </ul>
            </section>

            <section aria-labelledby="monthly" className="space-y-3">
              <h2 id="monthly" className={H2}>Vulnerabilities added each month</h2>
              <figure className="space-y-2">
                <Chart svg={charts.monthly} />
                <figcaption className="text-xs text-slate-500">Vulnerabilities added to the CISA KEV catalog in each of the 12 months to {data.label}. {data.label} is highlighted.</figcaption>
              </figure>
              <details className="text-sm text-slate-400">
                <summary className="cursor-pointer hover:text-slate-200">Table view</summary>
                <table className="mt-2 w-full max-w-md text-left">
                  <thead className="text-xs text-slate-500">
                    <tr><th className="py-1 pr-4 font-normal">Month</th><th className="py-1 pr-4 font-normal">Added</th><th className="py-1 font-normal">Used in ransomware</th></tr>
                  </thead>
                  <tbody>
                    {data.series.map((s) => (
                      <tr key={s.month} className="border-t border-slate-800"><td className="py-1 pr-4">{monthLabel(s.month)}</td><td className="py-1 pr-4">{s.count}</td><td className="py-1">{s.ransomware}</td></tr>
                    ))}
                  </tbody>
                </table>
              </details>
            </section>

            {charts.vendors && (
              <section aria-labelledby="vendors" className="space-y-3">
                <h2 id="vendors" className={H2}>Vendors with the most additions</h2>
                <figure className="space-y-2">
                  <Chart svg={charts.vendors} />
                  <figcaption className="text-xs text-slate-500">Vendors with the most KEV additions in {data.label}.</figcaption>
                </figure>
                <ul className="space-y-1 text-sm text-slate-400">
                  {data.vendors.map((v) => (
                    <li key={v.vendor}><span className="text-slate-300">{v.vendor}</span>: {v.count}{v.products.length > 0 && ` (${v.products.join(', ')})`}</li>
                  ))}
                </ul>
                {data.newVendors.length > 0 && <p className="text-sm text-slate-400">Vendors listed for the first time this month: {data.newVendors.join(', ')}.</p>}
              </section>
            )}

            {charts.timing && (
              <section aria-labelledby="timing" className="space-y-3">
                <h2 id="timing" className={H2}>How long each vulnerability had been public</h2>
                <figure className="space-y-2">
                  <Chart svg={charts.timing} />
                  <figcaption className="text-xs text-slate-500">
                    Days from NVD publication to KEV listing. The median was {data.timing.median !== null ? Math.round(data.timing.median) : 'not available'} days.
                  </figcaption>
                </figure>
              </section>
            )}

            <section aria-labelledby="ransomware" className="space-y-3">
              <h2 id="ransomware" className={H2}>Ransomware</h2>
              <p className="max-w-3xl text-sm text-slate-300">
                {data.ransomware.count} of the {data.total} additions in {data.label} {data.ransomware.count === 1 ? 'is' : 'are'} currently marked as used in ransomware campaigns. Across the whole catalog, {data.ransomware.catalogKnown.toLocaleString('en-US')} of{' '}
                {data.ransomware.catalogTotal.toLocaleString('en-US')} entries carry that mark. See the{' '}
                <Link href="/ransomware-groups" className="text-whatcyber-teal hover:underline">ransomware groups</Link> page for the groups behind them.
              </p>
              {data.ransomware.entries.length > 0 && (
                <ul className="space-y-1 text-sm text-slate-400">
                  {data.ransomware.entries.map((e) => (
                    <li key={e.cveId}>
                      <Link href={cveUrl(e.cveId)} className="font-mono text-whatcyber-teal hover:underline">{e.cveId}</Link>: {e.vendor} {e.product}
                    </li>
                  ))}
                </ul>
              )}
            </section>

            <section aria-labelledby="severity" className="space-y-3">
              <h2 id="severity" className={H2}>Severity and deadlines</h2>
              <p className="max-w-3xl text-sm text-slate-300">
                CVSS v3: {data.severity.critical} critical (9.0 or higher), {data.severity.high} high, {data.severity.medium} medium, {data.severity.low} low and {data.severity.unscored} unscored.
                {data.severity.epssMedian !== null && ` The median EPSS score was ${(data.severity.epssMedian * 100).toFixed(1)}%, and ${data.severity.epssHigh} entries had an EPSS of 10% or more.`}
                {data.deadline.median !== null && ` CISA gave a median of ${Math.round(data.deadline.median)} days to fix each one, and ${data.deadline.short} had a deadline of ${SHORT_DEADLINE_DAYS} days or less.`}
              </p>
            </section>

            <section aria-labelledby="entries" className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <h2 id="entries" className={H2 + ' flex-1'}>All {data.total} additions</h2>
                <Button type="button" variant="outline" size="sm" onClick={exportCsv} className="border-slate-600 text-slate-300">
                  <Download className="mr-1.5 h-3.5 w-3.5" aria-hidden />
                  Export CSV
                </Button>
              </div>
              <div className="overflow-x-auto rounded-lg border border-slate-800">
                <table className="w-full min-w-[720px] text-left text-sm">
                  <thead className="bg-slate-900/60 text-xs text-slate-500">
                    <tr>
                      {['CVE', 'Vendor', 'Product', 'Added', 'CISA due date', 'Ransomware use', 'CVSS v3', 'Days to KEV'].map((h) => (
                        <th key={h} className="px-3 py-2 font-normal">{h}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800 text-slate-300">
                    {data.entries.map((e) => (
                      <tr key={e.cveId}>
                        <td className="px-3 py-2"><Link href={cveUrl(e.cveId)} className="font-mono text-whatcyber-teal hover:underline">{e.cveId}</Link></td>
                        <td className="px-3 py-2">{e.vendor}</td>
                        <td className="px-3 py-2">{e.product}</td>
                        <td className="px-3 py-2 whitespace-nowrap">{e.dateAdded}</td>
                        <td className="px-3 py-2 whitespace-nowrap">{e.dueDate ?? ''}</td>
                        <td className="px-3 py-2">{e.ransomware ? 'Known' : 'Unknown'}</td>
                        <td className="px-3 py-2">{e.cvssScore !== null ? e.cvssScore.toFixed(1) : ''}</td>
                        <td className="px-3 py-2">{e.daysToKev ?? ''}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>

            <section aria-labelledby="method" className="space-y-3">
              <h2 id="method" className={H2}>Method</h2>
              {KEV_REPORT_METHOD.map((p) => (
                <p key={p} className="max-w-3xl text-sm text-slate-400">{p}</p>
              ))}
            </section>

            <section aria-labelledby="cite" className="space-y-3">
              <h2 id="cite" className={H2}>How to cite this report</h2>
              <p className="max-w-3xl rounded-lg border border-slate-700 bg-slate-800/50 p-3 text-sm text-slate-300">{kevReportCitation(data)}</p>
              <Button type="button" variant="outline" size="sm" onClick={copyCitation} className="border-slate-600 text-slate-300">
                <Link2 className="mr-1.5 h-3.5 w-3.5" aria-hidden />
                {copied ? 'Copied' : 'Copy citation'}
              </Button>
            </section>

            <nav aria-label="Other reports" className="flex flex-wrap justify-between gap-3 border-t border-slate-800 pt-4 text-sm">
              {hasPrev ? <Link href={reportPath(prev)} className="text-whatcyber-teal hover:underline">Previous: {monthLabel(prev)}</Link> : <span />}
              {hasNext ? <Link href={reportPath(next)} className="text-whatcyber-teal hover:underline">Next: {monthLabel(next)}</Link> : <span />}
            </nav>
          </>
        )}
      </div>
    </AppShell>
  );
}
