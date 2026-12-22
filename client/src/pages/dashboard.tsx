import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'wouter';
import type { DashboardOverview, MalwareWindow } from '@shared/dashboard';
import { ArticleViewer } from '@/components/article-viewer';
import { CountChart, SEVERITIES, SeverityChart, monthLabel } from '@/components/dashboard/charts';
import { ChartPanel, Panel, SectionHeading } from '@/components/dashboard/panel';
import { RankedTable } from '@/components/dashboard/ranked-table';
import { RelatedNews } from '@/components/dashboard/related-news';
import { GlobalThreatMap } from '@/components/global-threat-map';
import { AppShell } from '@/components/layout/app-shell';
import { DashboardSidebar } from '@/components/layout/sidebars/dashboard-sidebar';
import { Button } from '@/components/ui/button';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { cweUrl, vendorUrl } from '@/lib/urls';

const n = (value: number) => value.toLocaleString('en-US');

/** "+167% vs same period 2025" */
function change(now: number, before: number, year: number) {
  if (!before) return `${n(before)} in the same period of ${year - 1}`;
  const percent = Math.round(((now - before) / before) * 100);
  return `${percent > 0 ? '+' : ''}${n(percent)}% vs same period ${year - 1}`;
}

function StatTile({ label, value, note }: { label: string; value: string; note: string }) {
  return (
    <div className="flex flex-col rounded-xl border border-border bg-card p-4">
      <dt className="text-xs font-medium text-muted-foreground">{label}</dt>
      <dd className="mt-2 text-2xl font-semibold tracking-tight text-foreground xl:text-3xl">{value}</dd>
      <dd className="mt-1 text-xs text-muted-foreground">{note}</dd>
    </div>
  );
}

const MALWARE_RANGES: { value: MalwareWindow; label: string }[] = [
  { value: '7', label: 'Last 7 days' },
  { value: '30', label: 'Last 30 days' },
  { value: '90', label: 'Last 3 months' },
  { value: '365', label: 'Last year' },
];

const SECTION = 'scroll-mt-32 space-y-4 lg:scroll-mt-20';
const MORE_LINK = 'text-sm font-medium text-accent-foreground underline-offset-4 hover:underline';

function Overview({ data, onArticleClick }: { data: DashboardOverview; onArticleClick: (url: string) => void }) {
  const [malwareRange, setMalwareRange] = useState<MalwareWindow>('7');
  const [allWeaknesses, setAllWeaknesses] = useState(false);
  const { year, thisYear, samePeriodLastYear: last, kev } = data;
  const malware = data.malware[malwareRange];
  const industryTotal = data.industries.reduce((sum, i) => sum + i.value, 0) || 1;

  return (
    <>
      <dl className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-5 [&>*:first-child]:col-span-2 md:[&>*:first-child]:col-span-1">
        <StatTile label={`CVEs published in ${year}`} value={n(thisYear.cves)} note={change(thisYear.cves, last.cves, year)} />
        <StatTile label={`Critical CVEs in ${year}`} value={n(thisYear.critical)} note={change(thisYear.critical, last.critical, year)} />
        <StatTile label="Known exploited (CISA KEV)" value={n(kev.total)} note={`${n(kev.addedThisYear)} added in ${year}`} />
        <StatTile label="Used in ransomware" value={n(kev.ransomware)} note={`${Math.round((kev.ransomware / Math.max(kev.total, 1)) * 100)}% of known exploited`} />
        <StatTile label="CVEs tracked" value={n(data.totalCves)} note="Searchable on WhatCyber" />
      </dl>

      <section id="trends" aria-labelledby="trends-title" className={SECTION}>
        <SectionHeading id="trends-title" title="CVE trends" description={`How many vulnerabilities are published, and how severe they are. Figures for ${year} run to today; rejected CVEs are left out.`} />
        <ChartPanel
          title="CVEs published per year"
          description={`Since 1999. The faded bar is ${year} so far. Source: NVD.`}
          columns={['Year', 'CVEs']}
          rows={[...data.yearly].reverse().map((y) => [y.year, y.count])}
        >
          <CountChart data={data.yearly} xKey="year" unit="CVEs" tipTitle={(y) => (y === year ? `${y}, so far` : String(y))}
            label={`Column chart of CVEs published per year, from ${n(data.yearly[0].count)} in ${data.yearly[0].year} to ${n(thisYear.cves)} so far in ${year}.`} />
        </ChartPanel>
        <div className="grid gap-4 lg:grid-cols-2 2xl:grid-cols-3">
          <ChartPanel
            title="Severity by year"
            description="CVSS v3 rating of the CVEs published each year."
            columns={['Year', ...SEVERITIES.map((s) => s.label)]}
            rows={[...data.severity].reverse().map((s) => [s.year, ...SEVERITIES.map(({ key }) => s[key])])}
          >
            <SeverityChart data={data.severity} label={`Stacked columns of CVEs by severity since ${data.severity[0].year}. ${n(thisYear.critical)} are critical in ${year}.`} />
          </ChartPanel>
          <ChartPanel
            title="CVEs published per month"
            description="The last 24 months. The faded bar is the current month so far."
            columns={['Month', 'CVEs']}
            rows={[...data.monthly].reverse().map((m) => [monthLabel(m.month, true), m.count])}
          >
            <CountChart data={data.monthly} xKey="month" unit="CVEs" xFormat={(m) => monthLabel(m)} tipTitle={(m) => monthLabel(m, true)}
              label={`Column chart of CVEs published per month over 24 months, ending at ${n(data.monthly[data.monthly.length - 1].count)} this month.`} />
          </ChartPanel>
          <ChartPanel
            title="Added to CISA KEV per year"
            description="Vulnerabilities confirmed as exploited. The catalog opened in November 2021."
            columns={['Year', 'Added']}
            rows={[...kev.byYear].reverse().map((k) => [k.year, k.count])}
            className="lg:col-span-2 2xl:col-span-1"
          >
            <CountChart data={kev.byYear} xKey="year" unit="added" tipTitle={(y) => (y === year ? `${y}, so far` : String(y))}
              label={`Column chart of vulnerabilities added to CISA KEV per year, ${n(kev.addedThisYear)} so far in ${year}.`} />
          </ChartPanel>
        </div>
      </section>

      <section id="vendors" aria-labelledby="vendors-title" className={SECTION}>
        <SectionHeading id="vendors-title" title="Vendors and products" description="Who and what the CVEs affect. A CVE counts for every vendor and product it lists, including platforms the affected software runs on." />
        <div className="grid gap-4 lg:grid-cols-2">
          <Panel title="Top vendors" description="Ranked by CVEs since 2021.">
            <RankedTable
              nameLabel="Vendor"
              columns={[{ label: 'CVEs' }, { label: `In ${year}` }, { label: 'Exploited', title: 'Vulnerabilities CISA lists as exploited for this vendor' }]}
              rows={data.vendors.map((v) => ({ key: v.slug, name: v.name, href: vendorUrl(v.slug), values: [v.cves, v.cvesThisYear, v.kev] }))}
              empty="No vendor data yet."
              footer={<Link href="/vendors" className={MORE_LINK}>All vendors</Link>}
            />
          </Panel>
          <Panel title="Top products" description="Ranked by CVEs since 2021. Windows releases are grouped.">
            <RankedTable
              nameLabel="Product"
              columns={[{ label: 'CVEs' }, { label: `In ${year}` }]}
              rows={data.products.map((p) => ({
                key: `${p.vendorSlug}/${p.name}`, name: p.name, detail: p.vendorName,
                href: p.hasVendorPage ? vendorUrl(p.vendorSlug) : undefined, values: [p.cves, p.cvesThisYear],
              }))}
              empty="No product data yet."
            />
          </Panel>
        </div>
      </section>

      <section id="threats" aria-labelledby="threats-title" className={SECTION}>
        <SectionHeading id="threats-title" title="Weaknesses and threats" description="The flaws behind the CVEs, the malware in circulation and the industries in the news." />
        <div className="grid gap-4 lg:grid-cols-2 2xl:grid-cols-3">
          <Panel title="Top weaknesses" description="CWE types with the most CVEs." className="lg:col-span-2 2xl:col-span-1">
            <RankedTable
              nameLabel="Weakness"
              columns={[{ label: 'CVEs' }, { label: 'Exploited', title: 'How many of these CVEs are in CISA KEV' }]}
              rows={data.weaknesses.slice(0, allWeaknesses ? undefined : 10).map((w) => ({ key: w.cweId, name: w.cweId, detail: w.name, href: cweUrl(w.cweId), values: [w.cveCount, w.kevCount] }))}
              empty="No weakness data yet."
              footer={
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <Link href="/cwe" className={MORE_LINK}>All weaknesses</Link>
                  {data.weaknesses.length > 10 && (
                    <Button variant="ghost" size="sm" onClick={() => setAllWeaknesses((v) => !v)} aria-expanded={allWeaknesses}>
                      {allWeaknesses ? 'Show top 10' : `Show top ${data.weaknesses.length}`}
                    </Button>
                  )}
                </div>
              }
            />
          </Panel>
          <Panel
            title="Active malware"
            description="Samples shared on MalwareBazaar."
            action={
              <Select value={malwareRange} onValueChange={(v) => setMalwareRange(v as MalwareWindow)}>
                <SelectTrigger className="h-9 w-[140px] shrink-0" aria-label="Malware time range"><SelectValue /></SelectTrigger>
                <SelectContent>
                  {MALWARE_RANGES.map((range) => <SelectItem key={range.value} value={range.value}>{range.label}</SelectItem>)}
                </SelectContent>
              </Select>
            }
          >
            <RankedTable nameLabel="Family" columns={[{ label: 'Samples' }]} rows={malware.map((m) => ({ key: m.name, name: m.name, values: [m.value] }))} empty="No samples in this period." />
          </Panel>
          <Panel title="Targeted industries" description="Share of industry mentions in recent threat reports and articles.">
            <RankedTable
              nameLabel="Industry"
              columns={[{ label: 'Share' }]}
              rows={data.industries.map((i) => ({ key: i.name, name: i.name, values: [i.value] }))}
              format={(value) => `${((value / industryTotal) * 100).toFixed(1)}%`}
              empty="No industry data yet."
            />
          </Panel>
        </div>
      </section>

      <section id="map" aria-labelledby="map-title" className={SECTION}>
        <SectionHeading id="map-title" title="Global threat map" description="Where malware infrastructure is hosted around the world." />
        <GlobalThreatMap />
      </section>

      <section id="news" aria-labelledby="news-title" className={SECTION}>
        <SectionHeading id="news-title" title="In the news" description="What is being reported about these industries and malware families." />
        <RelatedNews industries={data.industries.map((i) => i.name)} malware={data.malware['7'].slice(0, 5).map((m) => m.name)} onArticleClick={onArticleClick} />
      </section>
    </>
  );
}

function LoadingOverview() {
  return (
    <div role="status" aria-label="Loading the dashboard" className="space-y-8">
      <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-5">
        {Array.from({ length: 5 }, (_, i) => <Skeleton key={i} className="h-28 rounded-xl" />)}
      </div>
      <Skeleton className="h-96 rounded-xl" />
      <div className="grid gap-4 lg:grid-cols-2">
        <Skeleton className="h-96 rounded-xl" />
        <Skeleton className="h-96 rounded-xl" />
      </div>
    </div>
  );
}

export default function Dashboard() {
  const [articleUrl, setArticleUrl] = useState<string | null>(null);
  const { data, isLoading, refetch } = useQuery<DashboardOverview>({
    queryKey: ['/api/stats/overview'],
    refetchOnWindowFocus: false,
  });

  return (
    <AppShell activeTab="dashboard" sidebar={<DashboardSidebar />}>
      <div className="mx-auto max-w-[1600px] space-y-10 p-4 pb-16 lg:p-8">
        <header className="flex flex-wrap items-end justify-between gap-x-6 gap-y-2">
          <div>
            <h1 className="text-2xl font-bold text-foreground lg:text-3xl">Threat intelligence dashboard</h1>
            <p className="mt-1 text-sm text-muted-foreground">Vulnerabilities, exploitation and malware activity in one view.</p>
          </div>
          {data && (
            <p className="text-xs text-muted-foreground">
              Updated {new Date(data.generatedAt).toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'UTC' })} UTC
            </p>
          )}
        </header>
        {data ? <Overview data={data} onArticleClick={setArticleUrl} /> : isLoading ? <LoadingOverview /> : (
          <div className="rounded-xl border border-border bg-card p-10 text-center">
            <p className="text-sm text-muted-foreground">The dashboard figures could not be loaded.</p>
            <Button variant="outline" className="mt-4" onClick={() => refetch()}>Try again</Button>
          </div>
        )}
      </div>
      <ArticleViewer articleUrl={articleUrl} onClose={() => setArticleUrl(null)} />
    </AppShell>
  );
}
