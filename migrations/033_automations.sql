-- Migration: when-if-then automations (WHA-95)
-- Date: 2026-12-24
-- New tables only, so it is safe to run before the code that uses them is live, and to rerun.
--
-- An automation belongs to a project. Its trigger, conditions and actions are one validated JSON
-- document (definition), with a version number so the format can change later.
--
-- automation_executions is both the history and the "never twice" record: one row per automation and
-- event, and the unique key means a run that is repeated, or two runs at once, act once.

CREATE TABLE IF NOT EXISTS automations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
  enabled BOOLEAN NOT NULL DEFAULT true,
  version SMALLINT NOT NULL DEFAULT 1,
  -- AutomationDefinition in shared/automations.ts
  definition JSONB NOT NULL,
  -- Events before this moment never trigger it. Set when it is created and when it is turned back on.
  active_since TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_triggered_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_automations_project ON automations (project_id);

-- One watermark: everything recorded up to then has been evaluated. It moves in the same transaction
-- that records the executions, so a run that dies half way is simply repeated.
CREATE TABLE IF NOT EXISTS automation_state (
  id SMALLINT PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  watermark TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS automation_executions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  automation_id UUID NOT NULL REFERENCES automations(id) ON DELETE CASCADE,
  project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  -- change:<cve_change_events.id>, kev:<CVE>, due:<CVE>:<date> or news:<url>:<CVE>
  event_key TEXT NOT NULL,
  trigger_type TEXT NOT NULL,
  cve_id TEXT,
  title TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (automation_id, event_key)
);
CREATE INDEX IF NOT EXISTS idx_automation_executions_project ON automation_executions (project_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_automation_executions_automation ON automation_executions (automation_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_automation_executions_created ON automation_executions (created_at);

-- What each action did for an execution.
CREATE TABLE IF NOT EXISTS automation_results (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  execution_id UUID NOT NULL REFERENCES automation_executions(id) ON DELETE CASCADE,
  action_type TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('queued', 'skipped', 'failed')),
  detail TEXT NOT NULL DEFAULT '',
  delivery_id UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_automation_results_execution ON automation_results (execution_id);
