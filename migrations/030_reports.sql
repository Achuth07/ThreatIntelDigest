-- Migration: scheduled project reports (WHA-90)
-- Date: 2026-12-23
-- New tables only, so it is safe to run before the code that uses them is live, and to rerun.

-- Which reports a project gets. No row means none: reports are off until a project admin asks.
CREATE TABLE IF NOT EXISTS report_schedules (
  project_id UUID PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
  daily BOOLEAN NOT NULL DEFAULT false,
  weekly BOOLEAN NOT NULL DEFAULT false,
  -- An IANA name, such as Europe/London. Days and weeks start at midnight there.
  timezone TEXT NOT NULL DEFAULT 'UTC' CHECK (length(timezone) BETWEEN 1 AND 64),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Reports are stored whole: CVE scores and KEV status change later, and a report should not.
CREATE TABLE IF NOT EXISTS reports (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  period TEXT NOT NULL CHECK (period IN ('daily', 'weekly')),
  timezone TEXT NOT NULL,
  starts_on DATE NOT NULL,
  ends_on DATE NOT NULL,
  -- ReportContent and ReportSummary in shared/reports.ts
  content JSONB NOT NULL,
  summary JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
-- One report per project and period, however often the job runs.
CREATE UNIQUE INDEX IF NOT EXISTS idx_reports_project_period ON reports (project_id, period, starts_on);
CREATE INDEX IF NOT EXISTS idx_reports_created ON reports (created_at);
