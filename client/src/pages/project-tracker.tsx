import { useEffect, useState } from 'react';
import { Link, useLocation, useParams, useSearch } from 'wouter';
import { ArrowLeft, ClipboardCheck, Loader2, MessageSquareText, Search } from 'lucide-react';
import { AppShell } from '@/components/layout/app-shell';
import { DashboardSidebar } from '@/components/layout/sidebars/dashboard-sidebar';
import { SEO } from '@/components/seo';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { AssigneeSelect, DueDate, FlagNote, StatusSelect } from '@/components/tracker/tracker-fields';
import { TrackerDialog } from '@/components/tracker/tracker-dialog';
import { useToast } from '@/hooks/use-toast';
import { apiErrorMessage } from '@/lib/organizations';
import { useProjects } from '@/lib/projects';
import { useTracker, useUpdateTracked } from '@/lib/tracker';
import { TRACKER_AGES, TRACKER_STATUSES, TRACKER_VIEWS, isClosed, type TrackedCve, type TrackerUpdate, type TrackerView } from '@shared/tracker';
import type { Project } from '@shared/projects';

// /projects/:projectId/tracker (WHA-88): the project's CVEs to triage, open and closed, with status,
// assignee, scores and CISA due dates. Filters live in the URL. Signed-in only, kept out of search.

const FIELD = 'h-9 rounded-md border border-slate-700 bg-slate-950 px-2 text-sm text-slate-200';
const AGE_LABELS: Record<number, string> = { 30: 'Last 30 days', 90: 'Last 90 days', 365: 'Last year', 0: 'Any time' };

function Row({ cve, project, selected, onSelect, onOpen, people, onChange, busy }: {
  cve: TrackedCve; project: Project; selected: boolean; onSelect: () => void; onOpen: () => void;
  people: { userId: number; name: string }[]; onChange: (change: Omit<TrackerUpdate, 'cveIds'>) => void; busy: boolean;
}) {
  const editable = project.role !== 'viewer';
  return (
    <li className={`flex gap-3 px-3 py-3 ${selected ? 'bg-cyan-950/20' : ''}`}>
      {editable && <Checkbox className="mt-1" checked={selected} onCheckedChange={onSelect} aria-label={`Select ${cve.cveId}`} />}
      <div className="flex min-w-0 flex-1 flex-col gap-3 xl:flex-row xl:items-start xl:justify-between">
        <div className="min-w-0 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <Link href={`/cve/${cve.cveId}`} className="text-sm font-medium text-whatcyber-teal hover:underline">{cve.cveId}</Link>
            <span className="text-xs tabular-nums text-slate-400">{cve.cvss === null ? 'Not scored yet' : `CVSS ${cve.cvss.toFixed(1)}`}</span>
            {cve.epss !== null && <span className="text-xs tabular-nums text-slate-400">EPSS {(cve.epss * 100).toFixed(1)}%</span>}
            {cve.kev && <Badge variant="outline" className="border-amber-700 text-[10px] text-amber-400">CISA KEV</Badge>}
            {cve.ransomware && <Badge variant="outline" className="border-red-800 text-[10px] text-red-400">Ransomware</Badge>}
            {!isClosed(cve.status) && <DueDate cve={cve} />}
          </div>
          {(cve.name || cve.description) && <p className="line-clamp-2 text-sm text-slate-300">{cve.name ?? cve.description}</p>}
          <FlagNote cve={cve} />
          {cve.note && <p className="line-clamp-1 text-xs text-slate-400">Note: {cve.note}</p>}
          {cve.matched.length > 0 && <p className="text-xs text-slate-500">Follows: {cve.matched.slice(0, 4).join(', ')}{cve.matched.length > 4 && ` and ${cve.matched.length - 4} more`}</p>}
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-2">
          <StatusSelect label={`Status of ${cve.cveId}`} value={cve.status} disabled={!editable || busy} onChange={(status) => onChange({ status })} className="w-48" />
          {people.length > 1 && <AssigneeSelect label={`Assignee of ${cve.cveId}`} value={cve.assignee?.userId ?? null} people={people} disabled={!editable || busy} onChange={(assigneeId) => onChange({ assigneeId })} className="w-36" />}
          <Button size="sm" variant="ghost" onClick={onOpen} aria-label={`Note and history of ${cve.cveId}`}><MessageSquareText className="h-4 w-4" /></Button>
        </div>
      </div>
    </li>
  );
}

function Tracker({ project }: { project: Project }) {
  const search = useSearch();
  const [, setLocation] = useLocation();
  const { toast } = useToast();
  const params = new URLSearchParams(search);
  const view = (Object.hasOwn(TRACKER_VIEWS, params.get('view') ?? '') ? params.get('view') : 'triage') as TrackerView;
  params.set('view', view);
  const { data, isLoading, isError, isFetching, isPlaceholderData, refetch } = useTracker(project.id, params.toString());
  const update = useUpdateTracked(project.id);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [open, setOpen] = useState<string | null>(null);
  const [text, setText] = useState(params.get('q') ?? '');
  const editable = project.role !== 'viewer';
  useEffect(() => { setSelected(new Set()); setText(new URLSearchParams(search).get('q') ?? ''); }, [search]);

  const go = (change: Record<string, string | null>) => {
    const next = new URLSearchParams(params);
    next.delete('page');
    for (const [name, value] of Object.entries(change)) value ? next.set(name, value) : next.delete(name);
    setLocation(`/projects/${project.id}/tracker?${next}`);
  };
  const save = async (cveIds: string[], change: Omit<TrackerUpdate, 'cveIds'>) => {
    try {
      const { changed } = await update.mutateAsync({ cveIds, ...change });
      setSelected(new Set());
      const what = cveIds.length === 1 ? cveIds[0] : `${changed} ${changed === 1 ? 'CVE' : 'CVEs'}`;
      toast({ title: change.status ? `${what}: ${TRACKER_STATUSES[change.status]}` : `Updated ${what}` });
    } catch (error) {
      toast({ title: 'Could not save the change', description: await apiErrorMessage(error), variant: 'destructive' });
    }
  };

  const cves = data?.cves ?? [];
  const pages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;
  const page = Number(params.get('page') ?? 1);
  const filtered = ['q', 'status', 'assignee', 'min_cvss', 'kev', 'overdue', 'flagged'].some((name) => params.get(name));
  const busy = update.isPending || isPlaceholderData;
  const toggle = (id: string) => setSelected((was) => { const next = new Set(was); if (!next.delete(id)) next.add(id); return next; });
  const check = (name: string, label: string) => (
    <label className="flex items-center gap-2 text-sm text-slate-300">
      <Checkbox checked={params.get(name) === '1'} onCheckedChange={(on) => go({ [name]: on === true ? '1' : null })} /> {label}
    </label>
  );

  return (
    <div className="space-y-4">
      <nav aria-label="Tracker views" className="flex gap-1 border-b border-slate-800">
        {(Object.keys(TRACKER_VIEWS) as TrackerView[]).map((v) => {
          const n = v === 'triage' ? (view === 'triage' && !isPlaceholderData ? data?.total : undefined) : data?.counts[v];
          return (
            <Link key={v} href={`/projects/${project.id}/tracker?view=${v}`} aria-current={v === view ? 'page' : undefined}
              className={`-mb-px border-b-2 px-3 py-2 text-sm ${v === view ? 'border-whatcyber-teal text-slate-100' : 'border-transparent text-slate-400 hover:text-slate-200'}`}>
              {TRACKER_VIEWS[v]}{n !== undefined && <span className="ml-1.5 tabular-nums text-slate-500">{n.toLocaleString('en-US')}</span>}
            </Link>
          );
        })}
      </nav>

      {view !== 'closed' && !!data?.counts.flagged && params.get('flagged') !== '1' && (
        <button type="button" onClick={() => setLocation(`/projects/${project.id}/tracker?view=open&flagged=1`)} className="w-full rounded-md border border-amber-900 px-3 py-2 text-left text-sm text-amber-400 hover:bg-amber-950/20">
          {data.counts.flagged} closed {data.counts.flagged === 1 ? 'CVE needs' : 'CVEs need'} another look. Show
        </button>
      )}

      <div className="flex flex-wrap items-center gap-3">
        <form onSubmit={(e) => { e.preventDefault(); go({ q: text.trim() || null }); }} className="relative">
          <Search className="absolute left-2 top-2.5 h-4 w-4 text-slate-500" />
          <Input value={text} onChange={(e) => setText(e.target.value)} placeholder={view === 'triage' ? 'CVE or KEV name' : 'CVE, KEV name or note'} aria-label="Search the tracker" maxLength={100} className="h-9 w-56 pl-8" />
        </form>
        {view === 'triage' ? (
          <select aria-label="Published or added to KEV" className={FIELD} value={params.get('days') ?? '90'} onChange={(e) => go({ days: e.target.value })}>
            {TRACKER_AGES.map((days) => <option key={days} value={days}>{AGE_LABELS[days]}</option>)}
          </select>
        ) : (
          <>
            <select aria-label="Filter by status" className={FIELD} value={params.get('status') ?? ''} onChange={(e) => go({ status: e.target.value || null })}>
              <option value="">Any status</option>
              {Object.entries(TRACKER_STATUSES).filter(([s]) => view !== 'closed' || isClosed(s as keyof typeof TRACKER_STATUSES)).map(([s, name]) => <option key={s} value={s}>{name}</option>)}
            </select>
            {(data?.people.length ?? 0) > 1 && (
              <select aria-label="Filter by assignee" className={FIELD} value={params.get('assignee') ?? ''} onChange={(e) => go({ assignee: e.target.value || null })}>
                <option value="">Anyone</option><option value="me">Me</option><option value="none">Unassigned</option>
                {data!.people.map((p) => <option key={p.userId} value={p.userId}>{p.name}</option>)}
              </select>
            )}
          </>
        )}
        <select aria-label="Lowest CVSS score" className={FIELD} value={params.get('min_cvss') ?? ''} onChange={(e) => go({ min_cvss: e.target.value || null })}>
          <option value="">Any CVSS</option><option value="9">9.0 and up</option><option value="7">7.0 and up</option><option value="4">4.0 and up</option>
        </select>
        {check('kev', 'In CISA KEV')}
        {view !== 'closed' && check('overdue', 'Overdue')}
        {filtered && <Button size="sm" variant="ghost" onClick={() => setLocation(`/projects/${project.id}/tracker?view=${view}`)}>Clear filters</Button>}
      </div>

      {editable && cves.length > 0 && (
        <div className="flex flex-wrap items-center gap-3 rounded-lg border border-slate-800 bg-slate-900/60 px-3 py-2">
          <label className="flex items-center gap-3 text-sm text-slate-300">
            <Checkbox checked={selected.size === cves.length ? true : selected.size ? 'indeterminate' : false} onCheckedChange={() => setSelected(selected.size === cves.length ? new Set() : new Set(cves.map((c) => c.cveId)))} />
            {selected.size ? `${selected.size} selected` : 'Select all on this page'}
          </label>
          {selected.size > 0 && (
            <>
              <StatusSelect label="Status for the selected CVEs" value={null} disabled={busy} onChange={(status) => save([...selected], { status })} />
              {data!.people.length > 1 && <AssigneeSelect label="Assignee for the selected CVEs" value={undefined} people={data!.people} disabled={busy} onChange={(assigneeId) => save([...selected], { assigneeId })} />}
            </>
          )}
        </div>
      )}

      {isLoading ? (
        <div className="flex justify-center p-8"><Loader2 className="h-6 w-6 animate-spin text-slate-500" /></div>
      ) : isError ? (
        <p className="text-sm text-slate-400">The tracker could not be loaded. <button type="button" onClick={() => refetch()} className="text-whatcyber-teal hover:underline">Try again</button></p>
      ) : cves.length === 0 ? (
        <p className="rounded-lg border border-slate-800 p-6 text-center text-sm text-slate-400">
          {view === 'triage' && !data!.followsTechnology
            ? <>This project does not follow any vendors or products yet. <Link href="/settings?tab=following" className="text-whatcyber-teal hover:underline">Choose what you run</Link> to see its CVEs here.</>
            : filtered ? 'No CVEs match these filters.'
            : view === 'triage' ? 'Nothing to triage in this period. Every matching CVE has a status.'
            : view === 'open' ? 'No open CVEs. Give one a status under To triage, or use Track on a CVE page.'
            : 'No closed CVEs yet.'}
        </p>
      ) : (
        <ul className={`divide-y divide-slate-800 rounded-lg border border-slate-800 bg-slate-900/40 ${isFetching && isPlaceholderData ? 'opacity-60' : ''}`}>
          {cves.map((cve) => (
            <Row key={cve.cveId} cve={cve} project={project} people={data!.people} busy={busy} selected={selected.has(cve.cveId)} onSelect={() => toggle(cve.cveId)}
              onOpen={() => setOpen(cve.cveId)} onChange={(change) => save([cve.cveId], change)} />
          ))}
        </ul>
      )}

      {(pages > 1 || page > 1) && (
        <div className="flex items-center justify-between text-sm text-slate-400">
          <Button size="sm" variant="outline" disabled={page <= 1} onClick={() => go({ page: String(page - 1) })}>Previous</Button>
          <span>Page {page.toLocaleString('en-US')} of {pages.toLocaleString('en-US')}</span>
          <Button size="sm" variant="outline" disabled={page >= pages} onClick={() => go({ page: String(page + 1) })}>Next</Button>
        </div>
      )}
      <TrackerDialog project={project} cveId={open} onClose={() => setOpen(null)} />
    </div>
  );
}

export default function ProjectTrackerPage() {
  const { projectId } = useParams<{ projectId: string }>();
  const { projects, signedIn, isLoading } = useProjects();
  const project = projects.find((p) => p.id === projectId);
  return (
    <AppShell activeTab="dashboard" sidebar={<DashboardSidebar />}>
      <SEO title="CVE tracker | WhatCyber" description="Give each CVE that affects your project a status and an owner." />
      <div className="mx-auto max-w-5xl space-y-6 p-4 lg:p-8">
        <div>
          <Link href="/projects" className="inline-flex items-center gap-1 text-sm text-slate-400 hover:text-whatcyber-teal"><ArrowLeft className="h-4 w-4" /> Projects</Link>
          <h1 className="mt-2 flex items-center gap-2 text-2xl font-bold text-slate-100"><ClipboardCheck className="h-6 w-6 text-whatcyber-teal" /> {project ? `${project.name}: CVE tracker` : 'CVE tracker'}</h1>
          <p className="mt-1 max-w-2xl text-sm text-slate-400">CVEs in the vendors and products this project follows. Give each one a status, and it moves out of To triage.</p>
        </div>
        {!signedIn ? <p className="text-slate-400"><Link href="/login" className="text-whatcyber-teal hover:underline">Sign in</Link> to use the tracker.</p>
          : isLoading ? <div className="flex justify-center p-8"><Loader2 className="h-6 w-6 animate-spin text-slate-500" /></div>
          : !project ? <p className="text-slate-400">No such project, or you no longer have access to it.</p>
          : <Tracker key={project.id} project={project} />}
      </div>
    </AppShell>
  );
}
