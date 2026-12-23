import { useMemo, useState, type ReactNode } from 'react';
import { Link, useLocation, useParams, useSearch } from 'wouter';
import { ArrowLeft, Download, FileText, Loader2, Sparkles } from 'lucide-react';
import { AppShell } from '@/components/layout/app-shell';
import { DashboardSidebar } from '@/components/layout/sidebars/dashboard-sidebar';
import { SEO } from '@/components/seo';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { useToast } from '@/hooks/use-toast';
import { apiErrorMessage } from '@/lib/organizations';
import { useProjects } from '@/lib/projects';
import { useReport, useReports, useSaveReportSettings } from '@/lib/reports';
import { downloadFile, reportCsv, reportFileName, reportPdf } from '@/lib/report-export';
import { ALERT_CHANGE_TYPES } from '@shared/alerts';
import { reportDate, reportRange, reportTitle, type Report, type ReportSettings } from '@shared/reports';
import type { Project } from '@shared/projects';

// /projects/:projectId/reports (WHA-90): a project's daily and weekly reports, and the settings for
// them. ?report= opens one; without it, the newest shows. Signed-in only, kept out of search.

const CVES_SHOWN = 25;

function timezones(current: string): string[] {
  const names = typeof Intl.supportedValuesOf === 'function' ? Intl.supportedValuesOf('timeZone') : [];
  return [...new Set(['UTC', current, Intl.DateTimeFormat().resolvedOptions().timeZone, ...names])].filter(Boolean);
}

function Settings({ project, settings }: { project: Project; settings: ReportSettings }) {
  const save = useSaveReportSettings(project.id);
  const { toast } = useToast();
  const editable = project.role === 'project_admin';
  const zones = useMemo(() => timezones(settings.timezone), [settings.timezone]);
  const off = !settings.daily && !settings.weekly;

  const change = async (next: Partial<ReportSettings>) => {
    // The first time reports are turned on, start with the timezone of the person doing it.
    const timezone = off && settings.timezone === 'UTC' && !next.timezone ? Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC' : settings.timezone;
    try {
      await save.mutateAsync({ ...settings, timezone, ...next });
    } catch (error) {
      toast({ title: 'Could not save the report settings', description: await apiErrorMessage(error), variant: 'destructive' });
    }
  };

  return (
    <section aria-label="Report settings" className="rounded-lg border border-slate-800 bg-slate-900/40 p-4">
      <div className="flex flex-wrap items-center gap-x-8 gap-y-3">
        {(['daily', 'weekly'] as const).map((period) => (
          <label key={period} className="flex items-center gap-2 text-sm text-slate-200">
            <Switch checked={settings[period]} disabled={!editable || save.isPending} onCheckedChange={(on) => change({ [period]: on })} />
            {period === 'daily' ? 'Daily report' : 'Weekly report'}
          </label>
        ))}
        <div className="flex items-center gap-2 text-sm text-slate-400">
          Timezone
          <Select value={settings.timezone} disabled={!editable || save.isPending} onValueChange={(timezone) => change({ timezone })}>
            <SelectTrigger className="h-8 w-56" aria-label="Timezone"><SelectValue /></SelectTrigger>
            <SelectContent className="max-h-72">{zones.map((zone) => <SelectItem key={zone} value={zone}>{zone.replace(/_/g, ' ')}</SelectItem>)}</SelectContent>
          </Select>
        </div>
      </div>
      <p className="mt-3 text-xs text-slate-500">
        A report covers the last full day, or the last week from Monday to Sunday, and usually arrives within a few hours of it ending.
        It is also sent to this project's alert channels.{editable ? '' : ' Only project admins can change this.'}
      </p>
      {!project.active && <p className="mt-2 text-xs text-amber-400">This project is paused, so no reports are made.</p>}
    </section>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="mt-6">
      <h3 className="mb-2 text-sm font-semibold uppercase tracking-wide text-slate-400">{title}</h3>
      {children}
    </section>
  );
}

function ReportView({ report, project }: { report: Report; project: Project }) {
  const { toast } = useToast();
  const [exporting, setExporting] = useState(false);
  const [all, setAll] = useState(false);
  const { counts, cves, due, news, actors } = report.content;

  const exportPdf = async () => {
    setExporting(true);
    try {
      downloadFile(reportFileName(report, project.slug, 'pdf'), await reportPdf(report, project.name));
    } catch {
      toast({ title: 'Could not make the PDF', description: 'Reload the page and try again.', variant: 'destructive' });
    } finally {
      setExporting(false);
    }
  };
  // The byte order mark makes Excel read the file as UTF-8.
  const exportCsv = () => downloadFile(reportFileName(report, project.slug, 'csv'), new Blob(['\ufeff', reportCsv(report)], { type: 'text/csv;charset=utf-8' }));

  return (
    <article className="min-w-0 rounded-lg border border-slate-800 bg-slate-900/40 p-4 lg:p-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold text-slate-100">{reportTitle(report)}</h2>
          <p className="text-xs text-slate-500">{report.timezone.replace(/_/g, ' ')} time</p>
        </div>
        <div className="flex gap-2">
          <Button size="sm" variant="outline" onClick={exportCsv}><Download className="mr-1 h-4 w-4" /> CSV</Button>
          <Button size="sm" variant="outline" onClick={exportPdf} disabled={exporting}>
            {exporting ? <Loader2 className="mr-1 h-4 w-4 animate-spin" /> : <Download className="mr-1 h-4 w-4" />} PDF
          </Button>
        </div>
      </div>

      <p className="mt-4 text-slate-200">{report.summary.overview}</p>
      {report.summary.points.length > 0 && (
        <ul className="mt-3 list-disc space-y-1.5 pl-5 text-sm text-slate-300">
          {report.summary.points.map((point) => <li key={point}>{point}</li>)}
        </ul>
      )}
      {report.summary.source === 'ai' && (
        <p className="mt-3 flex items-start gap-1.5 text-xs text-slate-500">
          <Sparkles className="mt-0.5 h-3 w-3 shrink-0" />
          Descriptions in this summary were written by AI and can be wrong. Counts, scores, KEV status and dates come from the data.
        </p>
      )}

      {cves.length > 0 && (
        <Section title={`CVEs (${counts.cves.toLocaleString('en-US')})`}>
          <ul className="divide-y divide-slate-800">
            {cves.slice(0, all ? undefined : CVES_SHOWN).map((c) => (
              <li key={c.id} className="py-2.5">
                <div className="flex flex-wrap items-center gap-2">
                  <Link href={`/cve/${c.id}`} className="text-sm font-medium text-whatcyber-teal hover:underline">{c.id}</Link>
                  <span className="text-xs tabular-nums text-slate-400">{c.cvss === null ? 'Not scored yet' : `CVSS ${c.cvss.toFixed(1)}`}</span>
                  {c.kev && <Badge variant="outline" className="border-amber-700 text-[10px] text-amber-400">CISA KEV</Badge>}
                  {c.ransomware && <Badge variant="outline" className="border-red-800 text-[10px] text-red-400">Ransomware</Badge>}
                </div>
                {(c.name || c.description) && <p className="mt-0.5 line-clamp-2 text-sm text-slate-300">{c.name ?? c.description}</p>}
                <p className="mt-0.5 text-xs text-slate-500">{c.changes.map((t) => ALERT_CHANGE_TYPES[t]).join(', ')} · Follows: {c.matched.join(', ')}</p>
              </li>
            ))}
          </ul>
          {cves.length > CVES_SHOWN && !all && <Button size="sm" variant="ghost" onClick={() => setAll(true)}>Show {cves.length - CVES_SHOWN} more</Button>}
          {counts.cves > cves.length && (all || cves.length <= CVES_SHOWN) && <p className="mt-2 text-xs text-slate-500">The {cves.length} most urgent are listed.</p>}
        </Section>
      )}

      {due.length > 0 && (
        <Section title="CISA due dates">
          <ul className="space-y-1.5 text-sm text-slate-300">
            {due.map((d) => (
              <li key={d.id}><span className="tabular-nums text-amber-400">{reportDate(d.dueDate)}</span> · <Link href={`/cve/${d.id}`} className="text-whatcyber-teal hover:underline">{d.id}</Link> {d.name}</li>
            ))}
          </ul>
        </Section>
      )}

      {actors.length > 0 && (
        <Section title="Threat actors">
          <ul className="space-y-1.5 text-sm text-slate-300">
            {actors.map((a) => (
              <li key={a.slug}>
                <Link href={`/threat-actors/${a.slug}`} className="text-whatcyber-teal hover:underline">{a.name}</Link>
                {a.stories > 0 && ` · ${a.stories} ${a.stories === 1 ? 'story' : 'stories'} in this period`}
                {a.cves.length > 0 && ` · known to have used ${a.cves.join(', ')}`}
              </li>
            ))}
          </ul>
        </Section>
      )}

      {news.length > 0 && (
        <Section title={`News (${counts.news.toLocaleString('en-US')})`}>
          <ul className="space-y-1.5 text-sm">
            {news.map((n, i) => (
              <li key={`${n.url}${i}`} className="text-slate-300">
                {n.url ? <a href={n.url} target="_blank" rel="noopener noreferrer" className="text-whatcyber-teal hover:underline">{n.title}</a> : n.title}
                <span className="text-xs text-slate-500"> · {n.source} · {n.matched.join(', ')}</span>
              </li>
            ))}
          </ul>
        </Section>
      )}
    </article>
  );
}

const Loading = () => <div className="flex justify-center p-8"><Loader2 className="h-6 w-6 animate-spin text-slate-500" /></div>;

export default function ProjectReportsPage() {
  const { projectId } = useParams<{ projectId: string }>();
  const { projects, signedIn, isLoading } = useProjects();
  const project = projects.find((p) => p.id === projectId);
  const list = useReports(project?.id);
  const [, setLocation] = useLocation();
  const reports = list.data?.reports ?? [];
  const selected = new URLSearchParams(useSearch()).get('report') ?? reports[0]?.id;
  const { data, isLoading: loadingReport, isError } = useReport(project?.id, selected);

  return (
    <AppShell activeTab="dashboard" sidebar={<DashboardSidebar />}>
      <SEO title="Project reports | WhatCyber" description="Daily and weekly reports for a project." />
      <div className="mx-auto max-w-6xl space-y-6 p-4 lg:p-8">
        <div>
          <Link href="/projects" className="inline-flex items-center gap-1 text-sm text-slate-400 hover:text-slate-200"><ArrowLeft className="h-4 w-4" /> Projects</Link>
          <h1 className="mt-2 flex items-center gap-2 text-2xl font-bold text-slate-100"><FileText className="h-6 w-6 text-whatcyber-teal" /> {project ? `Reports for ${project.name}` : 'Project reports'}</h1>
        </div>
        {!signedIn ? (
          <p className="text-slate-400"><Link href="/login" className="text-whatcyber-teal hover:underline">Sign in</Link> to see this project's reports.</p>
        ) : isLoading || (project && list.isLoading) ? <Loading /> : !project ? (
          <p className="text-slate-400">This project does not exist, or you do not have access to it.</p>
        ) : !list.data ? (
          <p className="text-slate-400">Could not load the reports. Reload the page to try again.</p>
        ) : (
          <>
            <Settings project={project} settings={list.data.settings} />
            {!reports.length ? (
              <p className="text-sm text-slate-400">
                {list.data.settings.daily || list.data.settings.weekly
                  ? 'No reports yet. The first one usually arrives within a few hours, if the project follows something.'
                  : 'No reports yet. Turn on daily or weekly reports to get the first one.'}
              </p>
            ) : (
              <div className="grid gap-6 lg:grid-cols-[15rem_minmax(0,1fr)]">
                <nav aria-label="Reports" className="max-h-48 overflow-y-auto lg:max-h-[70vh]">
                  <ul className="space-y-1">
                    {reports.map((r) => (
                      <li key={r.id}>
                        <button
                          type="button"
                          onClick={() => setLocation(`/projects/${project.id}/reports?report=${r.id}`)}
                          aria-current={r.id === selected ? 'true' : undefined}
                          className={`w-full rounded-md px-3 py-2 text-left text-sm ${r.id === selected ? 'bg-slate-800 text-slate-100' : 'text-slate-400 hover:bg-slate-900 hover:text-slate-200'}`}
                        >
                          {reportRange(r)}
                          <span className="block text-xs text-slate-500">{r.period === 'daily' ? 'Daily' : 'Weekly'} · {r.counts.cves.toLocaleString('en-US')} CVEs</span>
                        </button>
                      </li>
                    ))}
                  </ul>
                </nav>
                {loadingReport ? <Loading /> : isError || !data ? <p className="text-sm text-slate-400">That report does not exist any more.</p> : <ReportView key={data.report.id} report={data.report} project={project} />}
              </div>
            )}
          </>
        )}
      </div>
    </AppShell>
  );
}
