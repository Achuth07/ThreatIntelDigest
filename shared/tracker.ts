// The CVE tracker (WHA-88), shared by the server and the client: what a project has decided about
// each CVE. Stored in cve_trackers and cve_tracker_events (migrations/032_cve_trackers.sql).

/** The names match OpenCVE's, so tracking can be moved over from it. */
export const TRACKER_STATUSES = {
  to_evaluate: 'To evaluate',
  pending_review: 'Pending review',
  analysis_in_progress: 'Analysis in progress',
  remediation_in_progress: 'Remediation in progress',
  evaluated: 'Evaluated',
  resolved: 'Resolved',
  not_applicable: 'Not applicable',
  risk_accepted: 'Risk accepted',
} as const;
export type TrackerStatus = keyof typeof TRACKER_STATUSES;
export const isTrackerStatus = (value: unknown): value is TrackerStatus => typeof value === 'string' && Object.hasOwn(TRACKER_STATUSES, value);

/** Statuses with nothing left to do. */
export const CLOSED_STATUSES: readonly TrackerStatus[] = ['evaluated', 'resolved', 'not_applicable', 'risk_accepted'];
export const isClosed = (status: TrackerStatus | null) => !!status && CLOSED_STATUSES.includes(status);

/** triage: matches what the project follows, no decision yet. open includes closed CVEs that need another look. */
export const TRACKER_VIEWS = { triage: 'To triage', open: 'Open', closed: 'Closed' } as const;
export type TrackerView = keyof typeof TRACKER_VIEWS;

export const TRACKER_NOTE_MAX = 2000;
/** Most CVEs changed in one request. */
export const TRACKER_BULK_MAX = 100;
export const TRACKER_PAGE_SIZE = 50;
/** Published or added to KEV within this many days, for the triage view. 0 means any time. */
export const TRACKER_AGES = [30, 90, 365, 0] as const;

/** Why a closed CVE needs another look. */
export type TrackerFlag = 'kev' | 'score';

export interface TrackerPerson { userId: number; name: string }

export interface TrackedCve {
  cveId: string;
  /** null: not triaged yet. */
  status: TrackerStatus | null;
  assignee: TrackerPerson | null;
  note: string;
  flags: TrackerFlag[];
  updatedAt: string | null;
  name: string | null;
  description: string | null;
  cvss: number | null;
  epss: number | null;
  publishedAt: string | null;
  kev: boolean;
  ransomware: boolean;
  /** CISA's due date, YYYY-MM-DD. */
  dueDate: string | null;
  overdue: boolean;
  /** The followed vendors and products it affects. */
  matched: string[];
}

export interface TrackerList {
  view: TrackerView;
  cves: TrackedCve[];
  total: number;
  page: number;
  pageSize: number;
  counts: { open: number; closed: number; flagged: number };
  /** People who can be assigned: everyone who can see the project. */
  people: TrackerPerson[];
  /** The project follows a vendor or product, so there can be CVEs to triage. */
  followsTechnology: boolean;
}

export interface TrackerChange {
  status?: { from: TrackerStatus | null; to: TrackerStatus };
  /** Names as they were at the time. */
  assignee?: { from: string | null; to: string | null };
  note?: true;
  /** Someone looked again at a closed CVE and left it closed. */
  reviewed?: true;
}
export interface TrackerEvent { id: string; by: string | null; at: string; changes: TrackerChange }

export interface TrackerDetail { cve: TrackedCve; events: TrackerEvent[]; people: TrackerPerson[] }

export interface TrackerUpdate {
  cveIds: string[];
  status?: TrackerStatus;
  /** null unassigns. */
  assigneeId?: number | null;
  note?: string;
  reviewed?: true;
}
