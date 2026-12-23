import { useState } from 'react';
import { Link } from 'wouter';
import { Loader2, Trash2, UserPlus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { useToast } from '@/hooks/use-toast';
import { apiErrorMessage, useProjectMemberMutations, useProjectMembers } from '@/lib/organizations';
import { ORG_ROLE_LABELS, PROJECT_ROLES, PROJECT_ROLE_LABELS, type ProjectRole } from '@shared/organizations';
import type { Project } from '@shared/projects';

// Who works in a project (WHA-87). Owners and admins of the organization are in every project as
// project admins; members are added here with a role. Only project admins open this.

const ROLE_HELP: Record<ProjectRole, string> = {
  project_admin: 'Manages the project and who works in it',
  contributor: 'Changes what the project follows',
  viewer: 'Sees the project, its feed and adds their own alerts',
};

export function ProjectMembersDialog({ project, onClose }: { project: Project | null; onClose: () => void }) {
  const { data, isLoading } = useProjectMembers(project?.id);
  const { set, remove } = useProjectMemberMutations(project?.id ?? '');
  const { toast } = useToast();
  const [adding, setAdding] = useState('');
  const [addRole, setAddRole] = useState<ProjectRole>('viewer');
  const members = data?.members ?? [];
  const inProject = members.filter((m) => m.role !== null);
  const addable = members.filter((m) => m.role === null);

  const run = async (action: () => Promise<unknown>, failure: string) => {
    try { await action(); } catch (error) { toast({ title: failure, description: await apiErrorMessage(error), variant: 'destructive' }); }
  };

  return (
    <Dialog open={project !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-w-xl">
        <DialogHeader>
          <DialogTitle>People in {project?.name}</DialogTitle>
          <DialogDescription>
            Owners and admins of {project?.organizationName} are in every project. Add members here; they see only the projects they are added to.
          </DialogDescription>
        </DialogHeader>
        {isLoading ? (
          <div className="flex justify-center p-6"><Loader2 className="h-5 w-5 animate-spin text-slate-500" /></div>
        ) : (
          <div className="space-y-4">
            <ul className="divide-y divide-slate-800 rounded-md border border-slate-800">
              {inProject.map((m) => (
                <li key={m.userId} className="flex items-center justify-between gap-3 px-3 py-2">
                  <div className="min-w-0">
                    <div className="truncate text-sm text-slate-100">{m.name}</div>
                    <div className="truncate text-xs text-slate-500">{m.email}</div>
                  </div>
                  {m.inherited ? (
                    <Badge variant="outline" className="shrink-0 text-[10px]">{ORG_ROLE_LABELS[m.orgRole]} · all projects</Badge>
                  ) : (
                    <div className="flex shrink-0 items-center gap-1">
                      <Select value={m.role!} onValueChange={(role) => run(() => set.mutateAsync({ userId: m.userId, role: role as ProjectRole }), 'Could not change the role')}>
                        <SelectTrigger className="h-8 w-36" aria-label={`Role of ${m.name} in ${project?.name}`}><SelectValue /></SelectTrigger>
                        <SelectContent>
                          {PROJECT_ROLES.map((r) => <SelectItem key={r} value={r}>{PROJECT_ROLE_LABELS[r]}</SelectItem>)}
                        </SelectContent>
                      </Select>
                      <Button size="sm" variant="ghost" aria-label={`Remove ${m.name} from ${project?.name}`} className="text-slate-400 hover:text-red-400"
                        onClick={() => run(() => remove.mutateAsync(m.userId), 'Could not remove them')}>
                        <Trash2 className="h-4 w-4" />
                      </Button>
                    </div>
                  )}
                </li>
              ))}
            </ul>

            {addable.length > 0 ? (
              <div className="flex flex-wrap items-center gap-2">
                <Select value={adding} onValueChange={setAdding}>
                  <SelectTrigger className="h-9 min-w-48 flex-1" aria-label="Member to add"><SelectValue placeholder="Add a member" /></SelectTrigger>
                  <SelectContent>
                    {addable.map((m) => <SelectItem key={m.userId} value={String(m.userId)}>{m.name} ({m.email})</SelectItem>)}
                  </SelectContent>
                </Select>
                <Select value={addRole} onValueChange={(r) => setAddRole(r as ProjectRole)}>
                  <SelectTrigger className="h-9 w-36" aria-label="Role for the new member"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {PROJECT_ROLES.map((r) => <SelectItem key={r} value={r}>{PROJECT_ROLE_LABELS[r]}</SelectItem>)}
                  </SelectContent>
                </Select>
                <Button size="sm" disabled={!adding || set.isPending}
                  onClick={() => run(async () => { await set.mutateAsync({ userId: Number(adding), role: addRole }); setAdding(''); }, 'Could not add them')}>
                  <UserPlus className="mr-1 h-4 w-4" /> Add
                </Button>
                <p className="w-full text-xs text-slate-500">{ROLE_HELP[addRole]}.</p>
              </div>
            ) : (
              <p className="text-sm text-slate-500">
                Everyone in {project?.organizationName} is in this project.{' '}
                <Link href={`/organizations?org=${project?.organizationId}`} className="text-whatcyber-teal hover:underline">Invite people</Link> to add more.
              </p>
            )}
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
