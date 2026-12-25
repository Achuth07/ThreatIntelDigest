import { AlertTriangle, CalendarClock } from 'lucide-react';
import { reportDate } from '@shared/reports';
import { TRACKER_STATUSES, type TrackedCve, type TrackerPerson, type TrackerStatus } from '@shared/tracker';

// The pieces the tracker page and the CVE dialog share (WHA-88). Native selects: a page has 100 of them.

const SELECT = 'h-8 rounded-md border border-slate-700 bg-slate-950 px-2 text-sm text-slate-200 disabled:opacity-60';

export function StatusSelect({ value, onChange, label, disabled, className = '', placeholder }: {
  value: TrackerStatus | null; onChange: (status: TrackerStatus) => void; label: string; disabled?: boolean; className?: string; placeholder?: string;
}) {
  return (
    <select aria-label={label} value={value ?? ''} disabled={disabled} onChange={(e) => onChange(e.target.value as TrackerStatus)} className={`${SELECT} ${className}`}>
      {value === null && <option value="" disabled>{placeholder ?? 'Set status'}</option>}
      {Object.entries(TRACKER_STATUSES).map(([status, name]) => <option key={status} value={status}>{name}</option>)}
    </select>
  );
}

/** `value` is a user id, null for nobody, or undefined when nothing is chosen (the bulk bar). */
export function AssigneeSelect({ value, people, onChange, label, disabled, className = '' }: {
  value: number | null | undefined; people: TrackerPerson[]; onChange: (userId: number | null) => void; label: string; disabled?: boolean; className?: string;
}) {
  return (
    <select aria-label={label} value={value === undefined ? '' : value ?? 'none'} disabled={disabled}
      onChange={(e) => onChange(e.target.value === 'none' ? null : Number(e.target.value))} className={`${SELECT} ${className}`}>
      {value === undefined && <option value="" disabled>Assign to</option>}
      <option value="none">Unassigned</option>
      {people.map((p) => <option key={p.userId} value={p.userId}>{p.name}</option>)}
    </select>
  );
}

/** CISA's due date, red once it has passed on a CVE that is still open. */
export function DueDate({ cve }: { cve: Pick<TrackedCve, 'dueDate' | 'overdue'> }) {
  if (!cve.dueDate) return null;
  return (
    <span className={`inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-xs font-medium ${cve.overdue ? 'border-red-800 bg-red-950/40 text-red-400' : 'border-amber-800 text-amber-400'}`}>
      <CalendarClock className="h-3 w-3" /> {cve.overdue ? 'Overdue: CISA due' : 'CISA due'} {reportDate(cve.dueDate)}
    </span>
  );
}

export function flagText(cve: Pick<TrackedCve, 'flags' | 'status'>): string | null {
  if (!cve.flags.length) return null;
  const why = [...(cve.flags.includes('kev') ? ['was added to CISA KEV'] : []), ...(cve.flags.includes('score') ? ['was scored higher'] : [])].join(' and ');
  return `Needs another look: ${why} after it was closed.`;
}

export function FlagNote({ cve }: { cve: Pick<TrackedCve, 'flags' | 'status'> }) {
  const text = flagText(cve);
  return text ? <p className="flex items-start gap-1.5 text-xs text-amber-400"><AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" /> {text}</p> : null;
}
