import { useState } from 'react';
import { Link, useLocation } from 'wouter';
import { Building2, FolderKanban, Loader2, Pause, Pencil, Play, Plus, Trash2, Users } from 'lucide-react';
import { AppShell } from '@/components/layout/app-shell';
import { DashboardSidebar } from '@/components/layout/sidebars/dashboard-sidebar';
import { SEO } from '@/components/seo';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Badge } from '@/components/ui/badge';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { useToast } from '@/hooks/use-toast';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { ProjectMembersDialog } from '@/components/organizations/project-members-dialog';
import { selectProject, useCurrentProject, useProjectMutations, useProjectOverview } from '@/lib/projects';
import { useOrganizations } from '@/lib/organizations';
import { PROJECT_ROLE_LABELS, can } from '@shared/organizations';
import type { Project } from '@shared/projects';

// /projects (WHA-83): the user's projects, each with counts for what it follows, and create,
// rename, pause and delete. Grouped by organization (WHA-87), with the controls the user's role
// allows. Signed-in only, and kept out of search (vercel.json, seo-core.ts).

async function errorMessage(error: unknown): Promise<string> {
  const body = (error instanceof Error ? error.message : '').replace(/^\d+:\s*/, '');
  try { return JSON.parse(body).error ?? body; } catch { return body || 'Please try again.'; }
}

function Stat({ label, value, tone }: { label: string; value: number | undefined; tone?: 'danger' | 'warn' }) {
  const color = tone === 'danger' ? 'text-red-400' : tone === 'warn' ? 'text-amber-400' : 'text-slate-100';
  return (
    <div className="rounded-md border border-slate-800 bg-slate-950/60 px-3 py-2">
      <div className={`text-lg font-semibold tabular-nums ${color}`}>{value ?? '–'}</div>
      <div className="text-xs text-slate-500">{label}</div>
    </div>
  );
}

function ProjectCard({ project, current, onEdit, onDelete, onPeople }: { project: Project; current: boolean; onEdit: () => void; onDelete: () => void; onPeople: () => void }) {
  const { data, isLoading } = useProjectOverview(project.id);
  const { update } = useProjectMutations();
  const { toast } = useToast();
  const [, setLocation] = useLocation();
  const o = data?.overview;

  const togglePaused = async () => {
    try {
      await update.mutateAsync({ id: project.id, active: !project.active });
    } catch (error) {
      toast({ title: 'Could not update the project', description: await errorMessage(error), variant: 'destructive' });
    }
  };

  return (
    <li className={`rounded-lg border p-4 ${current ? 'border-cyan-700 bg-cyan-950/20' : 'border-slate-800 bg-slate-900/40'}`}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="flex flex-wrap items-center gap-2 text-base font-semibold text-slate-100">
            {project.name}
            {project.isDefault && <Badge variant="outline" className="text-[10px]">Default</Badge>}
            {!project.active && <Badge variant="secondary" className="text-[10px]">Paused</Badge>}
            {current && <Badge className="bg-cyan-800 text-[10px] text-cyan-100">Selected</Badge>}
            {!project.personal && project.role !== 'project_admin' && <Badge variant="outline" className="text-[10px]">{PROJECT_ROLE_LABELS[project.role]}</Badge>}
          </h2>
          {project.description && <p className="mt-1 text-sm text-slate-400">{project.description}</p>}
        </div>
        <div className="flex flex-wrap gap-2">
          <Button
            size="sm"
            variant="outline"
            onClick={() => { selectProject(project.id); setLocation('/watchlist'); }}
          >
            Open feed
          </Button>
          <Button size="sm" variant="outline" onClick={() => setLocation(`/projects/${project.id}/tracker`)}>Tracker</Button>
          <Button size="sm" variant="outline" onClick={() => setLocation(`/projects/${project.id}/reports`)}>Reports</Button>
          <Button size="sm" variant="outline" onClick={() => setLocation(`/projects/${project.id}/automations`)}>Automations</Button>
          {!project.personal && project.role === 'project_admin' && (
            <Button size="sm" variant="ghost" onClick={onPeople} aria-label={`People in ${project.name}`}><Users className="h-4 w-4" /></Button>
          )}
          {project.role === 'project_admin' && (
            <Button size="sm" variant="ghost" onClick={onEdit} aria-label={`Rename ${project.name}`}><Pencil className="h-4 w-4" /></Button>
          )}
          {!project.isDefault && project.role === 'project_admin' && (
            <Button size="sm" variant="ghost" onClick={togglePaused} disabled={update.isPending} aria-label={project.active ? `Pause ${project.name}` : `Resume ${project.name}`}>
              {project.active ? <Pause className="h-4 w-4" /> : <Play className="h-4 w-4" />}
            </Button>
          )}
          {!project.isDefault && can({ org: project.orgRole }, 'project:delete') && (
            <Button size="sm" variant="ghost" onClick={onDelete} className="text-slate-400 hover:text-red-400" aria-label={`Delete ${project.name}`}>
              <Trash2 className="h-4 w-4" />
            </Button>
          )}
        </div>
      </div>

      {isLoading ? (
        <div className="mt-4 flex justify-center"><Loader2 className="h-5 w-5 animate-spin text-slate-500" /></div>
      ) : (
        <>
          <div className="mt-4 grid grid-cols-3 gap-2">
            <Stat label="New CVEs this week" value={o?.newThisWeek} />
            <Stat label="Critical, last 30 days" value={o?.critical30d} tone="danger" />
            <Stat label="In CISA KEV" value={o?.kev} tone="warn" />
          </div>
          <p className="mt-3 text-xs text-slate-500">
            {o ? `${o.follows} followed (${o.technology} vendors and products) · ${o.channels} alert ${o.channels === 1 ? 'channel' : 'channels'}` : ''}
            {o && o.technology === 0 ? ' · CVE counts need a followed vendor or product.' : ''}
          </p>
        </>
      )}
    </li>
  );
}

export default function ProjectsPage() {
  const { projects, project: current, signedIn, isLoading } = useCurrentProject();
  const { create, update, remove } = useProjectMutations();
  const { toast } = useToast();
  const [editing, setEditing] = useState<Project | 'new' | null>(null);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [deleting, setDeleting] = useState<Project | null>(null);
  const [people, setPeople] = useState<Project | null>(null);
  const { organizations } = useOrganizations();
  // Where a new project can go: organizations where the user may create projects.
  const creatable = organizations.filter((o) => can({ org: o.role, personal: o.personal }, 'org:create_project'));
  const [organization, setOrganization] = useState('');
  const groups = organizations
    .map((o) => ({ org: o, projects: projects.filter((p) => p.organizationId === o.id) }))
    .filter((g) => g.projects.length || can({ org: g.org.role, personal: g.org.personal }, 'org:create_project'));

  const open = (target: Project | 'new', orgId?: string) => {
    setEditing(target);
    setName(target === 'new' ? '' : target.name);
    setDescription(target === 'new' ? '' : target.description);
    if (target === 'new') setOrganization(orgId ?? creatable[0]?.id ?? '');
  };

  const save = async () => {
    try {
      if (editing === 'new') {
        const org = organizations.find((o) => o.id === organization);
        const { project } = await create.mutateAsync({ name, description, organization: org && !org.personal ? org.id : undefined });
        selectProject(project.id);
        toast({ title: `Created ${project.name}`, description: 'It is now the selected project. Follow vendors and products to fill its feed.' });
      } else if (editing) {
        await update.mutateAsync({ id: editing.id, name, description });
      }
      setEditing(null);
    } catch (error) {
      toast({ title: 'Could not save the project', description: await errorMessage(error), variant: 'destructive' });
    }
  };

  const confirmDelete = async () => {
    if (!deleting) return;
    try {
      await remove.mutateAsync(deleting.id);
      toast({ title: `Deleted ${deleting.name}` });
    } catch (error) {
      toast({ title: 'Could not delete the project', description: await errorMessage(error), variant: 'destructive' });
    } finally {
      setDeleting(null);
    }
  };

  return (
    <AppShell activeTab="dashboard" sidebar={<DashboardSidebar />}>
      <SEO title="Projects | WhatCyber" description="Group what you follow into projects, each with its own feed and alerts." />
      <div className="mx-auto max-w-4xl space-y-6 p-4 lg:p-8">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h1 className="flex items-center gap-2 text-2xl font-bold text-slate-100"><FolderKanban className="h-6 w-6 text-whatcyber-teal" /> Projects</h1>
            <p className="mt-1 max-w-2xl text-sm text-slate-400">
              Each project has its own follows, alert channels and feed, so you can watch several clients, teams or environments separately.
              Your keyword watchlist shows in every project.
            </p>
          </div>
          {signedIn && (
            <Button onClick={() => open('new')} disabled={isLoading}>
              <Plus className="mr-1 h-4 w-4" /> New project
            </Button>
          )}
        </div>

        {!signedIn ? (
          <p className="text-slate-400"><Link href="/login" className="text-whatcyber-teal hover:underline">Sign in</Link> to use projects.</p>
        ) : isLoading ? (
          <div className="flex justify-center p-8"><Loader2 className="h-6 w-6 animate-spin text-slate-500" /></div>
        ) : (
          <div className="space-y-8">
            {groups.map(({ org, projects: list }) => (
              <section key={org.id} aria-label={org.name}>
                {organizations.length > 1 && (
                  <div className="mb-2 flex items-center justify-between gap-2">
                    <h2 className="flex items-center gap-2 text-sm font-semibold uppercase tracking-wide text-slate-400">
                      <Building2 className="h-4 w-4" /> {org.name}
                    </h2>
                    <div className="flex shrink-0 gap-3 whitespace-nowrap text-xs">
                      {!org.personal && can({ org: org.role }, 'org:create_project') && (
                        <button type="button" onClick={() => open('new', org.id)} className="text-whatcyber-teal hover:underline">New project here</button>
                      )}
                      {!org.personal && <Link href={`/organizations?org=${org.id}`} className="text-whatcyber-teal hover:underline">Members</Link>}
                    </div>
                  </div>
                )}
                {list.length ? (
                  <ul className="space-y-3">
                    {list.map((p) => (
                      <ProjectCard key={p.id} project={p} current={p.id === current?.id} onEdit={() => open(p)} onDelete={() => setDeleting(p)} onPeople={() => setPeople(p)} />
                    ))}
                  </ul>
                ) : (
                  <p className="text-sm text-slate-500">No projects yet.</p>
                )}
              </section>
            ))}
          </div>
        )}
      </div>

      <Dialog open={editing !== null} onOpenChange={(isOpen) => !isOpen && setEditing(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{editing === 'new' ? 'New project' : 'Edit project'}</DialogTitle>
            <DialogDescription>For example a client, a team or an environment.</DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            {editing === 'new' && creatable.length > 1 && (
              <Select value={organization} onValueChange={setOrganization}>
                <SelectTrigger aria-label="Organization for the project"><SelectValue placeholder="Organization" /></SelectTrigger>
                <SelectContent>{creatable.map((o) => <SelectItem key={o.id} value={o.id}>{o.name}</SelectItem>)}</SelectContent>
              </Select>
            )}
            <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={60} placeholder="Name" aria-label="Project name" autoFocus />
            <Textarea value={description} onChange={(e) => setDescription(e.target.value)} maxLength={500} placeholder="Description (optional)" aria-label="Project description" />
          </div>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setEditing(null)}>Cancel</Button>
            <Button onClick={save} disabled={!name.trim() || create.isPending || update.isPending}>
              {editing === 'new' ? 'Create' : 'Save'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <ProjectMembersDialog project={people} onClose={() => setPeople(null)} />

      <AlertDialog open={deleting !== null} onOpenChange={(isOpen) => !isOpen && setDeleting(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete {deleting?.name}?</AlertDialogTitle>
            <AlertDialogDescription>
              Its follows, alert channels, reports and CVE tracker are deleted too. This cannot be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={confirmDelete} className="bg-red-600 hover:bg-red-700">Delete project</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </AppShell>
  );
}
