import { useEffect, useState } from 'react';
import { Link } from 'wouter';
import { Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { useToast } from '@/hooks/use-toast';
import { apiErrorMessage } from '@/lib/organizations';
import { useTrackedCve, useUpdateTracked } from '@/lib/tracker';
import { TRACKER_NOTE_MAX, TRACKER_STATUSES, type TrackerChange, type TrackerUpdate } from '@shared/tracker';
import type { Project } from '@shared/projects';
import { AssigneeSelect, DueDate, FlagNote, StatusSelect } from './tracker-fields';

// One CVE in a project's tracker (WHA-88): status, assignee, note and history. Opened from the
// tracker page and from a CVE's own page.

function describe(c: TrackerChange): string {
  const parts: string[] = [];
  if (c.status) parts.push(c.status.from ? `changed the status from ${TRACKER_STATUSES[c.status.from]} to ${TRACKER_STATUSES[c.status.to]}` : `started tracking it as ${TRACKER_STATUSES[c.status.to]}`);
  if (c.assignee) parts.push(c.assignee.to ? `assigned it to ${c.assignee.to}` : `unassigned ${c.assignee.from ?? 'it'}`);
  if (c.note) parts.push('changed the note');
  if (c.reviewed) parts.push('looked at it again and left it closed');
  return parts.join(', ');
}

export function TrackerDialog({ project, cveId, onClose }: { project: Project | undefined; cveId: string | null; onClose: () => void }) {
  const { data, isLoading, isError } = useTrackedCve(project?.id, cveId);
  const update = useUpdateTracked(project?.id);
  const { toast } = useToast();
  const editable = !!project && project.role !== 'viewer';
  const cve = data?.cve;
  // null: not edited, so the saved note shows.
  const [note, setNote] = useState<string | null>(null);
  useEffect(() => setNote(null), [cveId, project?.id]);

  const save = async (change: Omit<TrackerUpdate, 'cveIds'>) => {
    try {
      await update.mutateAsync({ cveIds: [cve!.cveId], ...change });
      if (change.note !== undefined) setNote(null);
    } catch (error) {
      toast({ title: 'Could not save the change', description: await apiErrorMessage(error), variant: 'destructive' });
    }
  };

  return (
    <Dialog open={cveId !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="flex max-h-[calc(100dvh-12rem)] flex-col sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>{cveId}</DialogTitle>
          <DialogDescription>{cve?.name ?? cve?.description ?? `Tracking in ${project?.name ?? 'your project'}`}</DialogDescription>
        </DialogHeader>
        {isLoading && <div className="flex justify-center p-6"><Loader2 className="h-6 w-6 animate-spin text-slate-500" /></div>}
        {isError && <p className="text-sm text-slate-400">This CVE could not be loaded. Close this and try again.</p>}
        {cve && data && (
          <div className="-mr-2 min-h-0 flex-1 space-y-4 overflow-y-auto pr-2">
            <p className="text-xs text-slate-500">In the {project!.name} project. <Link href={`/projects/${project!.id}/tracker?view=open`} className="text-whatcyber-teal hover:underline">Open the tracker</Link></p>
            {cve.dueDate && <DueDate cve={cve} />}
            {cve.flags.length > 0 && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-amber-900 p-2">
                <FlagNote cve={cve} />
                {editable && <Button size="sm" variant="outline" disabled={update.isPending} onClick={() => save({ reviewed: true })}>Keep it closed</Button>}
              </div>
            )}
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1 text-xs text-slate-400">Status
                <StatusSelect label="Status" value={cve.status} placeholder="Not tracked yet" disabled={!editable || update.isPending} onChange={(status) => save({ status })} className="w-full" />
              </div>
              <div className="space-y-1 text-xs text-slate-400">Assignee
                <AssigneeSelect label="Assignee" value={cve.assignee?.userId ?? null} people={data.people} disabled={!editable || update.isPending} onChange={(assigneeId) => save({ assigneeId })} className="w-full" />
              </div>
            </div>
            <div className="space-y-2">
              <Textarea aria-label="Note" placeholder={editable ? 'Add a note, such as the fixed version or a ticket link' : 'No note'} value={note ?? cve.note} maxLength={TRACKER_NOTE_MAX} readOnly={!editable} onChange={(e) => setNote(e.target.value)} />
              {note !== null && note.trim() !== cve.note && (
                <div className="flex gap-2">
                  <Button size="sm" disabled={update.isPending} onClick={() => save({ note })}>Save note</Button>
                  <Button size="sm" variant="ghost" onClick={() => setNote(null)}>Cancel</Button>
                </div>
              )}
            </div>
            {!editable && <p className="text-xs text-slate-500">You can view this project but not change it.</p>}
            {data.events.length > 0 && (
              <section>
                <h3 className="mb-2 text-sm font-semibold text-slate-200">History</h3>
                <ol className="space-y-2 border-l border-slate-800 pl-3">
                  {data.events.map((e) => (
                    <li key={e.id} className="text-sm text-slate-300">
                      {e.by ?? 'Someone who left'} {describe(e.changes)}
                      <time dateTime={e.at} className="block text-xs text-slate-500">{new Date(e.at).toLocaleString()}</time>
                    </li>
                  ))}
                </ol>
              </section>
            )}
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
