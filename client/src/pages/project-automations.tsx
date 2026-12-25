import { useState } from 'react';
import { Link, useParams } from 'wouter';
import { ArrowLeft, Loader2, Pencil, Plus, Trash2, Workflow } from 'lucide-react';
import { AppShell } from '@/components/layout/app-shell';
import { DashboardSidebar } from '@/components/layout/sidebars/dashboard-sidebar';
import { SEO } from '@/components/seo';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useToast } from '@/hooks/use-toast';
import { useAutomationHistory, useAutomationMutations, useAutomations, type AutomationChannel, type AutomationsData, type TechnologyOption } from '@/lib/automations';
import { apiErrorMessage } from '@/lib/organizations';
import { useProjects } from '@/lib/projects';
import {
  CONDITION_FIELDS, MAX_CONDITIONS_PER_GROUP, MAX_DUE_DAYS, PREVIEW_DAYS, TRIGGERS, describeCondition,
  type Automation, type AutomationDefinition, type Condition, type ConditionField, type Preview, type TriggerType,
} from '@shared/automations';
import type { Project } from '@shared/projects';

// /projects/:projectId/automations (WHA-95): when-if-then rules for a project, a dry-run over the
// last week, and what they did. Signed-in only, kept out of search.

// ---- the editor's working copy: numbers stay text while typed ----
interface Row { field: ConditionField; op: string; value: string }
interface Draft { name: string; enabled: boolean; trigger: TriggerType; days: string; groups: Row[][]; channelId: string }

// The dry-run only reads; this stands in for a channel before the project has one.
const NO_CHANNEL = '00000000-0000-0000-0000-000000000000';
const NUMBER_HINTS: Partial<Record<ConditionField, string>> = { cvss: '0 to 10', epss: '0 to 1, such as 0.5', age_days: 'days' };
const newRow = (field: ConditionField = 'cvss'): Row => ({
  field, op: CONDITION_FIELDS[field].kind === 'number' ? 'gte' : CONDITION_FIELDS[field].kind === 'boolean' ? 'is' : 'in',
  value: CONDITION_FIELDS[field].kind === 'boolean' ? 'true' : '',
});

function toDraft(automation: Automation | null, channels: AutomationChannel[]): Draft {
  if (!automation) return { name: '', enabled: true, trigger: 'kev_added', days: '3', groups: [], channelId: channels.find((c) => c.enabled && c.confirmed)?.id ?? channels[0]?.id ?? '' };
  const d = automation.definition;
  return {
    name: automation.name, enabled: automation.enabled, trigger: d.trigger.type, days: String(d.trigger.days ?? 3), channelId: d.actions[0]?.channelId ?? '',
    groups: d.conditions.map((group) => group.map((c) => ({ field: c.field, op: c.op, value: Array.isArray(c.value) ? String(c.value[0]) : String(c.value) }))),
  };
}

/** The definition the API checks, or the first thing wrong with the draft. */
function toDefinition(draft: Draft, preview = false): { definition: AutomationDefinition } | { error: string } {
  const conditions: Condition[][] = [];
  for (const group of draft.groups) {
    const clean: Condition[] = [];
    for (const row of group) {
      const spec = CONDITION_FIELDS[row.field];
      if (spec.kind === 'number') {
        const value = Number(row.value);
        if (row.value.trim() === '' || !Number.isFinite(value) || value < spec.min || value > spec.max) return { error: `${spec.label} must be a number from ${spec.min} to ${spec.max}.` };
        clean.push({ field: row.field as 'cvss', op: row.op as 'gte', value });
      } else if (spec.kind === 'boolean') {
        clean.push({ field: row.field as 'kev', op: 'is', value: row.value === 'true' });
      } else {
        if (!row.value) return { error: `Choose a ${spec.label.toLowerCase()} for the condition, or remove it.` };
        clean.push(row.field === 'vendor' ? { field: 'vendor', op: 'in', value: [row.value] } : { field: 'product', op: 'in', value: [Number(row.value)] });
      }
    }
    if (clean.length) conditions.push(clean);
  }
  if (!draft.channelId && !preview) return { error: 'Choose a channel to notify. Add one in Settings first if there is none.' };
  const days = Number(draft.days);
  if (draft.trigger === 'kev_due_soon' && (!Number.isInteger(days) || days < 0 || days > MAX_DUE_DAYS)) return { error: `Choose how many days before the due date, from 0 to ${MAX_DUE_DAYS}.` };
  return {
    definition: {
      version: 1, conditions,
      trigger: draft.trigger === 'kev_due_soon' ? { type: draft.trigger, days } : { type: draft.trigger },
      actions: [{ type: 'notify', channelId: draft.channelId || NO_CHANNEL }],
    },
  };
}

function technologyName(options: TechnologyOption[]) {
  return {
    vendor: (slug: string) => options.find((o) => o.type === 'vendor' && o.vendor === slug)?.label ?? slug,
    product: (id: number) => options.find((o) => o.type === 'product' && o.productId === id)?.label ?? `product ${id}`,
  };
}

function sentence(automation: Automation, data: AutomationsData): string {
  const d = automation.definition;
  const when = d.trigger.type === 'kev_due_soon' ? `a CISA KEV due date is ${d.trigger.days} days away or less` : TRIGGERS[d.trigger.type].replace(/^A /, 'a ').replace(/^The /, 'the ').replace(/^News /, 'news ').replace(/^Affected /, 'affected ').replace(/^References /, 'references ');
  const names = technologyName(data.technology);
  const ifs = d.conditions.length ? ` if ${d.conditions.map((g) => g.map((c) => describeCondition(c, names)).join(' and ')).join(', or ')}` : '';
  const channel = data.channels.find((c) => c.id === d.actions[0]?.channelId);
  return `When ${when},${ifs ? ifs + ',' : ''} notify ${channel ? channel.name : 'a removed channel'}.`;
}

const when = (iso: string) => new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });

// ---- the editor ----
function Editor({ projectId, data, automation, onClose }: { projectId: string; data: AutomationsData; automation: Automation | null; onClose: () => void }) {
  const { create, update, preview } = useAutomationMutations(projectId);
  const { toast } = useToast();
  const [draft, setDraft] = useState<Draft>(() => toDraft(automation, data.channels));
  const [result, setResult] = useState<Preview | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const set = (change: Partial<Draft>) => { setDraft((d) => ({ ...d, ...change })); setResult(null); setProblem(null); };
  const setRow = (g: number, r: number, change: Partial<Row>) => set({ groups: draft.groups.map((group, gi) => gi !== g ? group : group.map((row, ri) => ri !== r ? row : { ...row, ...change })) });
  const saving = create.isPending || update.isPending;

  const check = (forPreview = false) => { const built = toDefinition(draft, forPreview); if ('error' in built) { setProblem(built.error); return null; } return built.definition; };
  const runPreview = async () => {
    const definition = check(true);
    if (!definition) return;
    try { setResult((await preview.mutateAsync(definition)).preview); } catch (error) { setProblem(await apiErrorMessage(error)); }
  };
  const save = async () => {
    const definition = check();
    if (!definition) return;
    if (!draft.name.trim()) { setProblem('Give the automation a name.'); return; }
    try {
      if (automation) await update.mutateAsync({ id: automation.id, name: draft.name, enabled: draft.enabled, definition });
      else await create.mutateAsync({ name: draft.name, enabled: draft.enabled, definition });
      toast({ title: automation ? 'Automation saved' : 'Automation created' });
      onClose();
    } catch (error) { setProblem(await apiErrorMessage(error)); }
  };

  const technology = (field: ConditionField) => data.technology.filter((o) => o.type === field);
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-h-[90vh] max-w-2xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{automation ? 'Edit automation' : 'New automation'}</DialogTitle>
          <DialogDescription>It looks at CVEs in the vendors and products this project follows.</DialogDescription>
        </DialogHeader>
        <div className="space-y-5">
          <Input aria-label="Name" placeholder="Name, such as KEV in my stack" maxLength={80} value={draft.name} onChange={(e) => set({ name: e.target.value })} />

          <section aria-label="When">
            <h3 className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-slate-400">When</h3>
            <div className="flex flex-wrap items-center gap-2">
              <Select value={draft.trigger} onValueChange={(v) => set({ trigger: v as TriggerType })}>
                <SelectTrigger className="w-full sm:w-96" aria-label="Trigger"><SelectValue /></SelectTrigger>
                <SelectContent>{(Object.keys(TRIGGERS) as TriggerType[]).map((t) => <SelectItem key={t} value={t}>{TRIGGERS[t]}</SelectItem>)}</SelectContent>
              </Select>
              {draft.trigger === 'kev_due_soon' && (
                <label className="flex items-center gap-2 text-sm text-slate-300">
                  within <Input aria-label="Days before the due date" className="h-9 w-20" inputMode="numeric" value={draft.days} onChange={(e) => set({ days: e.target.value })} /> days
                </label>
              )}
            </div>
          </section>

          <section aria-label="If">
            <h3 className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-slate-400">If</h3>
            {draft.groups.length === 0 && <p className="mb-2 text-sm text-slate-500">No conditions: every CVE that matches the trigger counts.</p>}
            {draft.groups.map((group, g) => (
              <div key={g} className="mb-2">
                {g > 0 && <p className="my-1 text-center text-xs font-semibold text-slate-500">OR</p>}
                <div className="space-y-2 rounded-md border border-slate-800 bg-slate-900/40 p-3">
                  {group.map((row, r) => {
                    const spec = CONDITION_FIELDS[row.field];
                    return (
                      <div key={r} className="flex flex-wrap items-center gap-2">
                        {r > 0 && <span className="text-xs font-semibold text-slate-500">AND</span>}
                        <Select value={row.field} onValueChange={(v) => setRow(g, r, newRow(v as ConditionField))}>
                          <SelectTrigger className="h-9 w-48" aria-label="Condition"><SelectValue /></SelectTrigger>
                          <SelectContent>{(Object.keys(CONDITION_FIELDS) as ConditionField[]).map((f) => <SelectItem key={f} value={f}>{CONDITION_FIELDS[f].label}</SelectItem>)}</SelectContent>
                        </Select>
                        {spec.kind === 'number' && (
                          <>
                            <Select value={row.op} onValueChange={(v) => setRow(g, r, { op: v })}>
                              <SelectTrigger className="h-9 w-32" aria-label="Comparison"><SelectValue /></SelectTrigger>
                              <SelectContent><SelectItem value="gte">is at least</SelectItem><SelectItem value="lte">is at most</SelectItem></SelectContent>
                            </Select>
                            <Input aria-label={`${spec.label} value`} className="h-9 w-24" inputMode="decimal" placeholder={NUMBER_HINTS[row.field]} value={row.value} onChange={(e) => setRow(g, r, { value: e.target.value })} />
                          </>
                        )}
                        {spec.kind === 'boolean' && (
                          <Select value={row.value} onValueChange={(v) => setRow(g, r, { value: v })}>
                            <SelectTrigger className="h-9 w-24" aria-label="Yes or no"><SelectValue /></SelectTrigger>
                            <SelectContent><SelectItem value="true">is yes</SelectItem><SelectItem value="false">is no</SelectItem></SelectContent>
                          </Select>
                        )}
                        {spec.kind === 'list' && (
                          <Select value={row.value} onValueChange={(v) => setRow(g, r, { value: v })}>
                            <SelectTrigger className="h-9 w-56" aria-label={spec.label}><SelectValue placeholder={technology(row.field).length ? `Choose a ${spec.label.toLowerCase()}` : `Follow a ${spec.label.toLowerCase()} first`} /></SelectTrigger>
                            <SelectContent>
                              {technology(row.field).map((o) => <SelectItem key={o.type === 'vendor' ? o.vendor : o.productId} value={o.type === 'vendor' ? o.vendor : String(o.productId)}>{o.label}</SelectItem>)}
                            </SelectContent>
                          </Select>
                        )}
                        <Button size="icon" variant="ghost" aria-label="Remove condition" onClick={() => set({ groups: draft.groups.map((gr, gi) => gi === g ? gr.filter((_, ri) => ri !== r) : gr).filter((gr) => gr.length) })}>
                          <Trash2 className="h-4 w-4" />
                        </Button>
                      </div>
                    );
                  })}
                  {group.length < MAX_CONDITIONS_PER_GROUP && (
                    <Button size="sm" variant="ghost" onClick={() => set({ groups: draft.groups.map((gr, gi) => gi === g ? [...gr, newRow()] : gr) })}><Plus className="mr-1 h-3.5 w-3.5" /> AND condition</Button>
                  )}
                </div>
              </div>
            ))}
            {draft.groups.length < data.limits.groups && (
              <Button size="sm" variant="outline" onClick={() => set({ groups: [...draft.groups, [newRow()]] })}><Plus className="mr-1 h-3.5 w-3.5" /> {draft.groups.length ? 'OR group' : 'Condition'}</Button>
            )}
          </section>

          <section aria-label="Then">
            <h3 className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-slate-400">Then</h3>
            {data.channels.length === 0 ? (
              <p className="text-sm text-amber-400">This project has no alert channel yet. <Link href="/settings" className="underline">Add one in Settings</Link>, then come back.</p>
            ) : (
              <div className="flex flex-wrap items-center gap-2 text-sm text-slate-300">
                Notify
                <Select value={draft.channelId} onValueChange={(v) => set({ channelId: v })}>
                  <SelectTrigger className="h-9 w-64" aria-label="Channel"><SelectValue placeholder="Choose a channel" /></SelectTrigger>
                  <SelectContent>{data.channels.map((c) => <SelectItem key={c.id} value={c.id}>{c.name}{c.enabled && c.confirmed ? '' : ' (not active)'}</SelectItem>)}</SelectContent>
                </Select>
              </div>
            )}
            <p className="mt-1.5 text-xs text-slate-500">Assigning, changing status and adding tags come with the CVE tracker.</p>
          </section>

          <label className="flex items-center gap-2 text-sm text-slate-200"><Switch checked={draft.enabled} onCheckedChange={(enabled) => set({ enabled })} /> Turned on</label>

          {result && (
            <section aria-label="Dry-run result" className="rounded-md border border-slate-800 bg-slate-900/40 p-3 text-sm">
              <p className="font-medium text-slate-200">
                {result.total === 0 ? `Nothing matched in the last ${PREVIEW_DAYS} days.` : `${result.total.toLocaleString('en-US')} ${result.total === 1 ? 'CVE' : 'CVEs'} would have matched in the last ${PREVIEW_DAYS} days.`}
              </p>
              {result.matches.length > 0 && (
                <ul className="mt-2 space-y-1 text-slate-300">
                  {result.matches.map((m) => (
                    <li key={`${m.cveId}${m.at}`}>
                      <Link href={`/cve/${m.cveId}`} className="text-whatcyber-teal hover:underline">{m.cveId}</Link>{' '}
                      <span className="text-xs text-slate-500">{m.cvss === null ? 'Not scored' : `CVSS ${m.cvss.toFixed(1)}`}{m.kev ? ' · KEV' : ''} · {when(m.at)}</span>
                    </li>
                  ))}
                </ul>
              )}
              {result.total > result.matches.length && <p className="mt-1 text-xs text-slate-500">The latest {result.matches.length} are listed. Nothing was sent.</p>}
            </section>
          )}
          {problem && <p role="alert" className="text-sm text-red-400">{problem}</p>}
        </div>
        <DialogFooter className="gap-2 sm:gap-2">
          <Button variant="outline" onClick={runPreview} disabled={preview.isPending || saving}>{preview.isPending && <Loader2 className="mr-1 h-4 w-4 animate-spin" />} Preview last {PREVIEW_DAYS} days</Button>
          <Button onClick={save} disabled={saving}>{saving && <Loader2 className="mr-1 h-4 w-4 animate-spin" />} {automation ? 'Save' : 'Create'}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ---- the list ----
function List({ project, data }: { project: Project; data: AutomationsData }) {
  const { update, remove } = useAutomationMutations(project.id);
  const { toast } = useToast();
  const [editing, setEditing] = useState<Automation | 'new' | null>(null);
  const editable = project.role === 'project_admin';
  const full = data.automations.length >= data.limits.automations;

  const fail = async (title: string, error: unknown) => toast({ title, description: await apiErrorMessage(error), variant: 'destructive' });
  return (
    <section aria-label="Automations">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-slate-400">{data.automations.length} of {data.limits.automations} automations{editable ? '' : ' · only project admins can change them'}</p>
        {editable && <Button size="sm" disabled={full} onClick={() => setEditing('new')}><Plus className="mr-1 h-4 w-4" /> New automation</Button>}
      </div>
      {!project.active && <p className="mb-3 text-xs text-amber-400">This project is paused, so no automation runs.</p>}
      {data.automations.length === 0 ? (
        <p className="rounded-lg border border-slate-800 bg-slate-900/40 p-4 text-sm text-slate-400">
          No automations yet. For example: when a CVE is added to CISA KEV and affects this project, notify your Slack channel.
        </p>
      ) : (
        <ul className="space-y-3">
          {data.automations.map((a) => (
            <li key={a.id} className="rounded-lg border border-slate-800 bg-slate-900/40 p-4">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0">
                  <h2 className="font-medium text-slate-100">{a.name}</h2>
                  <p className="mt-0.5 text-sm text-slate-300">{sentence(a, data)}</p>
                  <p className="mt-1 text-xs text-slate-500">{a.executions.toLocaleString('en-US')} {a.executions === 1 ? 'time' : 'times'} so far{a.lastTriggeredAt ? ` · last ${when(a.lastTriggeredAt)}` : ''}</p>
                </div>
                <div className="flex items-center gap-2">
                  <Switch aria-label={`Turn ${a.name} ${a.enabled ? 'off' : 'on'}`} checked={a.enabled} disabled={!editable || update.isPending}
                    onCheckedChange={async (enabled) => { try { await update.mutateAsync({ id: a.id, enabled }); } catch (e) { await fail('Could not change the automation', e); } }} />
                  {editable && (
                    <>
                      <Button size="icon" variant="ghost" aria-label={`Edit ${a.name}`} onClick={() => setEditing(a)}><Pencil className="h-4 w-4" /></Button>
                      <Button size="icon" variant="ghost" aria-label={`Delete ${a.name}`} disabled={remove.isPending}
                        onClick={async () => { if (window.confirm(`Delete "${a.name}"? Its history is deleted too.`)) { try { await remove.mutateAsync(a.id); } catch (e) { await fail('Could not delete the automation', e); } } }}>
                        <Trash2 className="h-4 w-4" />
                      </Button>
                    </>
                  )}
                </div>
              </div>
            </li>
          ))}
        </ul>
      )}
      <p className="mt-4 text-xs text-slate-500">
        Automations run after each CVE update, which can be a few hours apart. They only act on events after they were turned on, and each CVE and event acts once.
        Only CVEs in the vendors and products this project follows are considered.
      </p>
      {editing && <Editor key={editing === 'new' ? 'new' : editing.id} projectId={project.id} data={data} automation={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />}
    </section>
  );
}

// ---- the history ----
function History({ projectId, active }: { projectId: string; active: boolean }) {
  const { data, isLoading, isError } = useAutomationHistory(projectId, active);
  if (isLoading) return <div className="flex justify-center p-8"><Loader2 className="h-6 w-6 animate-spin text-slate-500" /></div>;
  if (isError || !data) return <p className="text-sm text-slate-400">Could not load the history. Reload the page to try again.</p>;
  if (!data.executions.length) return <p className="text-sm text-slate-400">Nothing yet. When an automation acts, what it did is listed here.</p>;
  return (
    <div className="overflow-x-auto rounded-lg border border-slate-800">
      <table className="w-full text-left text-sm">
        <thead className="bg-slate-900/60 text-xs uppercase tracking-wide text-slate-400">
          <tr><th className="px-3 py-2">When</th><th className="px-3 py-2">Automation</th><th className="px-3 py-2">CVE</th><th className="px-3 py-2">What it did</th></tr>
        </thead>
        <tbody className="divide-y divide-slate-800 text-slate-300">
          {data.executions.map((e) => (
            <tr key={e.id}>
              <td className="whitespace-nowrap px-3 py-2 text-xs text-slate-400">{when(e.at)}</td>
              <td className="px-3 py-2">{e.automationName}<span className="block text-xs text-slate-500">{TRIGGERS[e.trigger]}</span></td>
              <td className="px-3 py-2">{e.cveId ? <Link href={`/cve/${e.cveId}`} className="text-whatcyber-teal hover:underline">{e.cveId}</Link> : '—'}<span className="line-clamp-1 block text-xs text-slate-500">{e.title.replace(`${e.cveId}: `, '')}</span></td>
              <td className="px-3 py-2">
                {e.results.map((r, i) => (
                  <div key={i} className="flex flex-wrap items-center gap-1.5">
                    <Badge variant="outline" className={`text-[10px] ${r.status === 'queued' ? 'border-emerald-800 text-emerald-400' : 'border-amber-700 text-amber-400'}`}>{r.status === 'queued' ? 'sent' : r.status}</Badge>
                    <span className="text-xs text-slate-400">{r.detail}</span>
                  </div>
                ))}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export default function ProjectAutomationsPage() {
  const { projectId } = useParams<{ projectId: string }>();
  const { projects, signedIn, isLoading } = useProjects();
  const project = projects.find((p) => p.id === projectId);
  const list = useAutomations(project?.id);
  const [tab, setTab] = useState('automations');

  return (
    <AppShell activeTab="dashboard" sidebar={<DashboardSidebar />}>
      <SEO title="Project automations | WhatCyber" description="When-if-then automations for a project." />
      <div className="mx-auto max-w-5xl space-y-6 p-4 lg:p-8">
        <div>
          <Link href="/projects" className="inline-flex items-center gap-1 text-sm text-slate-400 hover:text-slate-200"><ArrowLeft className="h-4 w-4" /> Projects</Link>
          <h1 className="mt-2 flex items-center gap-2 text-2xl font-bold text-slate-100"><Workflow className="h-6 w-6 text-whatcyber-teal" /> {project ? `Automations for ${project.name}` : 'Project automations'}</h1>
        </div>
        {!signedIn ? (
          <p className="text-slate-400"><Link href="/login" className="text-whatcyber-teal hover:underline">Sign in</Link> to see this project's automations.</p>
        ) : isLoading || (project && list.isLoading) ? (
          <div className="flex justify-center p-8"><Loader2 className="h-6 w-6 animate-spin text-slate-500" /></div>
        ) : !project ? (
          <p className="text-slate-400">This project does not exist, or you do not have access to it.</p>
        ) : !list.data ? (
          <p className="text-slate-400">Could not load the automations. Reload the page to try again.</p>
        ) : (
          <Tabs value={tab} onValueChange={setTab}>
            <TabsList>
              <TabsTrigger value="automations">Automations</TabsTrigger>
              <TabsTrigger value="history">History</TabsTrigger>
            </TabsList>
            <TabsContent value="automations" className="mt-4"><List project={project} data={list.data} /></TabsContent>
            <TabsContent value="history" className="mt-4"><History projectId={project.id} active={tab === 'history'} /></TabsContent>
          </Tabs>
        )}
      </div>
    </AppShell>
  );
}
