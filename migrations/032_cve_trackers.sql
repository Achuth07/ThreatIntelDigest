-- Migration: the CVE tracker (WHA-88)
-- Date: 2026-12-25
-- What a project has decided about a CVE: status, assignee and note, with a history of every change.
-- A CVE that matches the project's follows but has no row has not been triaged yet.
-- New tables only, so it is safe to run before the code that uses them is live, and to rerun.

CREATE TABLE IF NOT EXISTS cve_trackers (
  project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  -- No foreign key: a KEV entry can be tracked before NVD's record of it arrives.
  cve_id TEXT NOT NULL CHECK (cve_id ~ '^CVE-[0-9]{4}-[0-9]{4,}$'),
  status TEXT NOT NULL DEFAULT 'to_evaluate' CHECK (status IN ('to_evaluate', 'pending_review', 'analysis_in_progress',
    'remediation_in_progress', 'evaluated', 'resolved', 'not_applicable', 'risk_accepted')),
  assignee_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  note TEXT NOT NULL DEFAULT '' CHECK (length(note) <= 2000),
  -- KEV status and score when it was closed (or last looked at since). A closed CVE that has entered
  -- KEV or scored higher since then is shown as needing another look.
  seen_kev BOOLEAN,
  seen_score NUMERIC(3,1),
  updated_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (project_id, cve_id)
);
CREATE INDEX IF NOT EXISTS idx_cve_trackers_assignee ON cve_trackers (assignee_id) WHERE assignee_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS cve_tracker_events (
  id BIGSERIAL PRIMARY KEY,
  project_id UUID NOT NULL,
  cve_id TEXT NOT NULL,
  -- NULL once the person's account is deleted.
  user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  -- TrackerChange in shared/tracker.ts
  changes JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  FOREIGN KEY (project_id, cve_id) REFERENCES cve_trackers (project_id, cve_id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_cve_tracker_events_cve ON cve_tracker_events (project_id, cve_id, id);
