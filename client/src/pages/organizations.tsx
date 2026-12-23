import { useEffect, useState } from 'react';
import { Link, useLocation, useSearch } from 'wouter';
import { Building2, Check, Copy, Loader2, LogOut, Mail, Pencil, Plus, RefreshCw, Trash2, Users, X } from 'lucide-react';
import { AppShell } from '@/components/layout/app-shell';
import { DashboardSidebar } from '@/components/layout/sidebars/dashboard-sidebar';
import { ProjectMembersDialog } from '@/components/organizations/project-members-dialog';
import { SEO } from '@/components/seo';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { useToast } from '@/hooks/use-toast';
import { getAuthenticatedUser } from '@/lib/auth';
import { useProjects } from '@/lib/projects';
import { apiErrorMessage, useOrganization, useOrganizationMutations, useOrganizations, type InviteResult } from '@/lib/organizations';
import {
  INVITE_ROLES, ORG_ROLES, ORG_ROLE_LABELS, PROJECT_ROLE_LABELS, can, canSetRole, type OrgRole, type Organization,
} from '@shared/organizations';
import type { Project } from '@shared/projects';

// /organizations (WHA-87): the user's organizations, and for the selected one its members, roles,
// invitations and projects. Signed-in only, and kept out of search (vercel.json, seo-core.ts).
// Every control is checked again by the server.

function OrganizationDetail({ org, onDeleted }: { org: Organization; onDeleted: () => void }) {
  const { data, isLoading } = useOrganization(org.id);
  const { projects } = useProjects();
  const m = useOrganizationMutations();
  const { toast } = useToast();
  const me = getAuthenticatedUser();
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<OrgRole>('member');
  const [sent, setSent] = useState<InviteResult | null>(null);
  const [copied, setCopied] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [name, setName] = useState(org.name);
  const [confirm, setConfirm] = useState<'delete' | 'leave' | null>(null);
  const [membersOf, setMembersOf] = useState<Project | null>(null);

  const access = { org: org.role, personal: org.personal };
  const orgProjects = projects.filter((p) => p.organizationId === org.id);
  const projectName = (id: string) => orgProjects.find((p) => p.id === id)?.name ?? 'a project';
  const myId = data?.members.find((x) => x.email.toLowerCase() === me?.email?.toLowerCase())?.userId;

  const run = async (action: () => Promise<unknown>, failure: string, success?: string) => {
    try {
      await action();
      if (success) toast({ title: success });
      return true;
    } catch (error) {
      toast({ title: failure, description: await apiErrorMessage(error), variant: 'destructive' });
      return false;
    }
  };

  const invite = async () => {
    try {
      const result = await m.invite.mutateAsync({ id: org.id, email, role });
      setSent(result);
      setCopied(false);
      setEmail('');
    } catch (error) {
      toast({ title: 'Could not send the invitation', description: await apiErrorMessage(error), variant: 'destructive' });
    }
  };

  const copy = async (link: string) => {
    await navigator.clipboard.writeText(link);
    setCopied(true);
  };

  if (org.personal) {
    return (
      <section className="rounded-lg border border-slate-800 bg-slate-900/40 p-5">
        <h2 className="text-lg font-semibold text-slate-100">Personal</h2>
        <p className="mt-2 text-sm text-slate-400">
          Your personal organization holds your own projects ({orgProjects.length}), and only you can see it.
          To work with others, create an organization and invite them.
        </p>
      </section>
    );
  }

  return (
    <section className="space-y-6 rounded-lg border border-slate-800 bg-slate-900/40 p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="flex items-center gap-2 text-lg font-semibold text-slate-100">
            {org.name} <Badge variant="outline" className="text-[10px]">{ORG_ROLE_LABELS[org.role]}</Badge>
          </h2>
          <p className="text-sm text-slate-500">{org.members} {org.members === 1 ? 'member' : 'members'} · {orgProjects.length} projects you can see</p>
        </div>
        <div className="flex flex-wrap gap-2">
          {can(access, 'org:rename') && (
            <Button size="sm" variant="ghost" onClick={() => { setName(org.name); setRenaming(true); }} aria-label={`Rename ${org.name}`}><Pencil className="h-4 w-4" /></Button>
          )}
          <Button size="sm" variant="ghost" onClick={() => setConfirm('leave')}><LogOut className="mr-1 h-4 w-4" /> Leave</Button>
          {can(access, 'org:delete') && (
            <Button size="sm" variant="ghost" className="text-slate-400 hover:text-red-400" onClick={() => setConfirm('delete')} aria-label={`Delete ${org.name}`}>
              <Trash2 className="h-4 w-4" />
            </Button>
          )}
        </div>
      </div>

      {isLoading || !data ? (
        <div className="flex justify-center p-6"><Loader2 className="h-5 w-5 animate-spin text-slate-500" /></div>
      ) : (
        <>
          <div>
            <h3 className="mb-2 flex items-center gap-2 text-sm font-semibold text-slate-200"><Users className="h-4 w-4" /> Members</h3>
            <ul className="divide-y divide-slate-800 rounded-md border border-slate-800">
              {data.members.map((member) => {
                const roles = ORG_ROLES.filter((r) => r === member.role || canSetRole(org.role, member.role, r));
                const removable = member.userId !== myId && canSetRole(org.role, member.role, null) && can(access, 'org:manage_members');
                return (
                  <li key={member.userId} className="flex flex-wrap items-center justify-between gap-3 px-3 py-2">
                    <div className="min-w-0">
                      <div className="truncate text-sm text-slate-100">{member.name}{member.userId === myId ? ' (you)' : ''}</div>
                      <div className="truncate text-xs text-slate-500">{member.email}</div>
                      {member.role === 'member' && (
                        <div className="mt-1 text-xs text-slate-400">
                          {member.projects.length
                            ? member.projects.map((p) => `${projectName(p.id)} (${PROJECT_ROLE_LABELS[p.role].toLowerCase()})`).join(', ')
                            : 'Not in any project yet'}
                        </div>
                      )}
                      {member.role !== 'member' && <div className="mt-1 text-xs text-slate-500">All projects</div>}
                    </div>
                    <div className="flex items-center gap-1">
                      {/* Your own role is changed by another owner, so you never lock yourself out. */}
                      {can(access, 'org:manage_members') && member.userId !== myId && roles.length > 1 ? (
                        <Select value={member.role} onValueChange={(r) => run(() => m.setRole.mutateAsync({ id: org.id, userId: member.userId, role: r as OrgRole }), 'Could not change the role')}>
                          <SelectTrigger className="h-8 w-28" aria-label={`Role of ${member.name}`}><SelectValue /></SelectTrigger>
                          <SelectContent>{roles.map((r) => <SelectItem key={r} value={r}>{ORG_ROLE_LABELS[r]}</SelectItem>)}</SelectContent>
                        </Select>
                      ) : (
                        <Badge variant="secondary" className="text-[10px]">{ORG_ROLE_LABELS[member.role]}</Badge>
                      )}
                      {removable && (
                        <Button size="sm" variant="ghost" className="text-slate-400 hover:text-red-400" aria-label={`Remove ${member.name}`}
                          onClick={() => run(() => m.removeMember.mutateAsync({ id: org.id, userId: member.userId }), 'Could not remove them', `Removed ${member.name}`)}>
                          <Trash2 className="h-4 w-4" />
                        </Button>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
          </div>

          {can(access, 'org:invite') && (
            <div>
              <h3 className="mb-2 flex items-center gap-2 text-sm font-semibold text-slate-200"><Mail className="h-4 w-4" /> Invite people</h3>
              <form className="flex flex-wrap gap-2" onSubmit={(e) => { e.preventDefault(); invite(); }}>
                <Input type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="name@company.com" aria-label="Email address to invite" className="min-w-56 flex-1" />
                <Select value={role} onValueChange={(r) => setRole(r as OrgRole)}>
                  <SelectTrigger className="w-32" aria-label="Role for the invitation"><SelectValue /></SelectTrigger>
                  <SelectContent>{INVITE_ROLES.map((r) => <SelectItem key={r} value={r}>{ORG_ROLE_LABELS[r]}</SelectItem>)}</SelectContent>
                </Select>
                <Button type="submit" disabled={!email.trim() || m.invite.isPending}>Invite</Button>
              </form>
              <p className="mt-1 text-xs text-slate-500">Admins manage members and every project. Members see only the projects you add them to.</p>
              {sent && (
                <div className="mt-3 rounded-md border border-slate-700 bg-slate-950/60 p-3 text-sm">
                  <p className="text-slate-300">
                    {sent.emailSent ? `Invitation emailed to ${sent.invitation.email}.` : `The email to ${sent.invitation.email} could not be sent.`} You can also share this link; it works only for someone signed in with that address.
                  </p>
                  <div className="mt-2 flex gap-2">
                    <Input readOnly value={sent.link} aria-label="Invitation link" className="font-mono text-xs" />
                    <Button type="button" size="sm" variant="outline" onClick={() => copy(sent.link)} aria-label="Copy invitation link">
                      {copied ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />}
                    </Button>
                    <Button type="button" size="sm" variant="ghost" onClick={() => setSent(null)} aria-label="Close"><X className="h-4 w-4" /></Button>
                  </div>
                </div>
              )}
              {data.invitations.length > 0 && (
                <ul className="mt-3 divide-y divide-slate-800 rounded-md border border-slate-800">
                  {data.invitations.map((inv) => (
                    <li key={inv.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-sm">
                      <div className="min-w-0">
                        <span className="text-slate-200">{inv.email}</span>{' '}
                        <span className="text-xs text-slate-500">
                          {ORG_ROLE_LABELS[inv.role].toLowerCase()} · {inv.expired ? 'expired' : `expires ${new Date(inv.expiresAt).toLocaleDateString()}`}
                        </span>
                      </div>
                      <div className="flex gap-1">
                        <Button size="sm" variant="ghost" aria-label={`Resend the invitation to ${inv.email}`}
                          onClick={() => run(async () => { setSent(await m.resend.mutateAsync({ id: org.id, invitationId: inv.id })); setCopied(false); }, 'Could not resend')}>
                          <RefreshCw className="h-4 w-4" />
                        </Button>
                        <Button size="sm" variant="ghost" className="text-slate-400 hover:text-red-400" aria-label={`Withdraw the invitation to ${inv.email}`}
                          onClick={() => run(() => m.revoke.mutateAsync({ id: org.id, invitationId: inv.id }), 'Could not withdraw it', 'Invitation withdrawn')}>
                          <X className="h-4 w-4" />
                        </Button>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}

          <div>
            <h3 className="mb-2 text-sm font-semibold text-slate-200">Projects</h3>
            {orgProjects.length ? (
              <ul className="divide-y divide-slate-800 rounded-md border border-slate-800">
                {orgProjects.map((p) => (
                  <li key={p.id} className="flex items-center justify-between gap-2 px-3 py-2 text-sm">
                    <span className="text-slate-200">{p.name} <span className="text-xs text-slate-500">· you are {PROJECT_ROLE_LABELS[p.role].toLowerCase()}</span></span>
                    {p.role === 'project_admin' && <Button size="sm" variant="outline" onClick={() => setMembersOf(p)}>People</Button>}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-sm text-slate-500">
                {can(access, 'org:create_project') ? <>No projects yet. <Link href="/projects" className="text-whatcyber-teal hover:underline">Create one</Link> in this organization.</> : 'You have not been added to a project yet.'}
              </p>
            )}
          </div>
        </>
      )}

      <Dialog open={renaming} onOpenChange={setRenaming}>
        <DialogContent>
          <DialogHeader><DialogTitle>Rename organization</DialogTitle><DialogDescription>Members see the new name straight away.</DialogDescription></DialogHeader>
          <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={80} aria-label="Organization name" autoFocus />
          <DialogFooter>
            <Button variant="ghost" onClick={() => setRenaming(false)}>Cancel</Button>
            <Button disabled={!name.trim() || m.rename.isPending} onClick={async () => { if (await run(() => m.rename.mutateAsync({ id: org.id, name }), 'Could not rename it')) setRenaming(false); }}>Save</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <AlertDialog open={confirm !== null} onOpenChange={(open) => !open && setConfirm(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{confirm === 'delete' ? `Delete ${org.name}?` : `Leave ${org.name}?`}</AlertDialogTitle>
            <AlertDialogDescription>
              {confirm === 'delete'
                ? 'Its projects, their follows and alert channels, open invitations and API keys are deleted for everyone. This cannot be undone.'
                : 'You lose access to its projects, and your alert channels in them are deleted. An owner or admin can invite you again.'}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction className="bg-red-600 hover:bg-red-700" onClick={async () => {
              const ok = confirm === 'delete'
                ? await run(() => m.remove.mutateAsync(org.id), 'Could not delete it', `Deleted ${org.name}`)
                : myId !== undefined && await run(() => m.leave.mutateAsync({ id: org.id, userId: myId }), 'Could not leave', `You left ${org.name}`);
              setConfirm(null);
              if (ok) onDeleted();
            }}>
              {confirm === 'delete' ? 'Delete organization' : 'Leave'}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <ProjectMembersDialog project={membersOf} onClose={() => setMembersOf(null)} />
    </section>
  );
}

export default function OrganizationsPage() {
  const { organizations, signedIn, isLoading, max } = useOrganizations();
  const { create } = useOrganizationMutations();
  const { toast } = useToast();
  const search = useSearch();
  const [, setLocation] = useLocation();
  const requested = new URLSearchParams(search).get('org');
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState('');

  const selected = organizations.find((o) => o.id === requested) ?? organizations.find((o) => !o.personal) ?? organizations[0];
  const choose = (id: string) => setLocation(`/organizations?org=${id}`);
  const owned = organizations.filter((o) => !o.personal && o.role === 'owner').length;

  useEffect(() => { if (requested && !isLoading && organizations.length && !organizations.some((o) => o.id === requested)) setLocation('/organizations'); }, [requested, isLoading, organizations, setLocation]);

  const save = async () => {
    try {
      const { organization } = await create.mutateAsync(name);
      setCreating(false);
      choose(organization.id);
      toast({ title: `Created ${organization.name}`, description: 'Invite people, then create projects for them.' });
    } catch (error) {
      toast({ title: 'Could not create the organization', description: await apiErrorMessage(error), variant: 'destructive' });
    }
  };

  return (
    <AppShell activeTab="dashboard" sidebar={<DashboardSidebar />}>
      <SEO title="Organizations | WhatCyber" description="Share projects with your team, with roles for each member." />
      <div className="mx-auto max-w-4xl space-y-6 p-4 lg:p-8">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h1 className="flex items-center gap-2 text-2xl font-bold text-slate-100"><Building2 className="h-6 w-6 text-whatcyber-teal" /> Organizations</h1>
            <p className="mt-1 max-w-2xl text-sm text-slate-400">
              Work on projects with your team. Owners and admins manage every project; members see only the projects they are added to,
              as a project admin, contributor or viewer.
            </p>
          </div>
          {signedIn && (
            <Button onClick={() => { setName(''); setCreating(true); }} disabled={isLoading || (max !== undefined && owned >= max)}>
              <Plus className="mr-1 h-4 w-4" /> New organization
            </Button>
          )}
        </div>

        {!signedIn ? (
          <p className="text-slate-400"><Link href="/login" className="text-whatcyber-teal hover:underline">Sign in</Link> to use organizations.</p>
        ) : isLoading ? (
          <div className="flex justify-center p-8"><Loader2 className="h-6 w-6 animate-spin text-slate-500" /></div>
        ) : (
          <>
            <div className="flex flex-wrap gap-2" role="tablist" aria-label="Organizations">
              {organizations.map((o) => (
                <button key={o.id} type="button" role="tab" aria-selected={o.id === selected?.id} onClick={() => choose(o.id)}
                  className={`rounded-md border px-3 py-1.5 text-sm ${o.id === selected?.id ? 'border-cyan-700 bg-cyan-950/30 text-cyan-100' : 'border-slate-800 bg-slate-900/40 text-slate-300 hover:border-slate-600'}`}>
                  {o.name}{o.personal ? '' : <span className="ml-1 text-xs text-slate-500">· {ORG_ROLE_LABELS[o.role].toLowerCase()}</span>}
                </button>
              ))}
            </div>
            {selected && <OrganizationDetail key={selected.id} org={selected} onDeleted={() => setLocation('/organizations')} />}
          </>
        )}
      </div>

      <Dialog open={creating} onOpenChange={setCreating}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>New organization</DialogTitle>
            <DialogDescription>For example your company or team. You will be its owner.</DialogDescription>
          </DialogHeader>
          <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={80} placeholder="Name" aria-label="Organization name" autoFocus
            onKeyDown={(e) => { if (e.key === 'Enter' && name.trim()) save(); }} />
          <DialogFooter>
            <Button variant="ghost" onClick={() => setCreating(false)}>Cancel</Button>
            <Button onClick={save} disabled={!name.trim() || create.isPending}>Create</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </AppShell>
  );
}
