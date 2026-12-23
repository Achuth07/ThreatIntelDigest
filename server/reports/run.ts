import { randomUUID } from 'node:crypto';
import { sql, type SQL } from 'drizzle-orm';
import { ALERT_CHANGE_TYPES } from '../../shared/alerts.js';
import { REPORT_PERIODS, reportRange, type ReportContent, type ReportPeriod, type ReportSummary } from '../../shared/reports.js';
import { listFollows } from '../follows.js';
import { SETTLE_SECONDS } from '../notifications/alerts.js';
import type { NotificationMessage } from '../notifications/channels.js';
import { queueAlert } from '../notifications/service.js';
import { buildContent, lastFullPeriod, loadPeriod, type Window } from './content.js';
import { hasNews, type Summarizer } from './summary.js';

// The report job (WHA-90). Runs with the CVE sync, which is set to hourly but which GitHub starts only
// every 4 to 10 hours (December 2026), and makes each report that is due and
// not made yet: the last full day or week in the project's timezone. The report and the messages
// about it are saved together, so running again, or two runs at once, sends nothing twice.
// scripts/run_alerts.ts then sends the messages.

interface Executor { execute(query: SQL): Promise<{ rows: any[] }> }
interface Database extends Executor { transaction<T>(work: (tx: any) => Promise<T>): Promise<T> }

export const RETENTION_DAYS: Record<ReportPeriod, number> = { daily: 90, weekly: 730 };
/** Most CVEs listed in a message. The report has the rest. */
const MESSAGE_ITEMS = 10;

export interface ReportRun { made: number; messages: number; failed: number }

export function reportMessage(
  report: { id: string; period: ReportPeriod; startsOn: string; endsOn: string; content: ReportContent; summary: ReportSummary },
  project: { id: string; name: string }, siteUrl: string,
): NotificationMessage {
  const { counts, cves } = report.content;
  const url = `${siteUrl}/projects/${project.id}/reports?report=${report.id}`;
  return {
    event: 'report.ready',
    title: `${report.period === 'daily' ? 'Daily' : 'Weekly'} report for ${project.name}: ${reportRange(report)}`,
    text: report.summary.overview,
    url,
    fields: [
      { name: 'CVEs', value: counts.cves.toLocaleString('en-US') }, { name: 'Critical', value: counts.critical.toLocaleString('en-US') },
      { name: 'Added to CISA KEV', value: counts.kevAdded.toLocaleString('en-US') }, { name: 'CISA due dates', value: counts.due.toLocaleString('en-US') },
      { name: 'News stories', value: counts.news.toLocaleString('en-US') },
    ],
    items: cves.slice(0, MESSAGE_ITEMS).map(cve => ({
      title: cve.name ? `${cve.id}: ${cve.name}` : cve.id,
      url: `${siteUrl}/cve/${cve.id}`,
      detail: [cve.changes.map(change => ALERT_CHANGE_TYPES[change]).join(', '), cve.cvss === null ? 'Not scored yet' : `CVSS ${cve.cvss.toFixed(1)}`,
        ...(cve.kev && !cve.changes.includes('kev_added') ? ['In CISA KEV'] : []), `Follows: ${cve.matched.slice(0, 4).join(', ')}`].join(' · '),
    })),
    data: { report_id: report.id, project: project.name, period: report.period, starts_on: report.startsOn, ends_on: report.endsOn, counts, summary: report.summary },
  };
}

export async function runReports(database: Database, siteUrl: string, summarizer: Summarizer, now = new Date()): Promise<ReportRun> {
  const run: ReportRun = { made: 0, messages: 0, failed: 0 };
  const { rows: schedules } = await database.execute(sql`
    SELECT s.project_id, s.daily, s.weekly, s.timezone, p.name FROM report_schedules s JOIN projects p ON p.id = s.project_id
    WHERE p.active AND (s.daily OR s.weekly) ORDER BY s.timezone, s.project_id`);

  for (const period of REPORT_PERIODS) {
    // Schedules come ordered by timezone, so a period's events are loaded once and then let go.
    let loaded: { window: Window; events: Awaited<ReturnType<typeof loadPeriod>> } | null = null;
    for (const schedule of schedules.filter(s => s[period])) {
      try {
        const window = await lastFullPeriod(database, period, schedule.timezone, now);
        // A sync that is still running may be adding to the period.
        if (new Date(window.until).getTime() > now.getTime() - SETTLE_SECONDS * 1000) continue;
        const { rows: existing } = await database.execute(sql`
          SELECT 1 FROM reports WHERE project_id = ${schedule.project_id}::uuid AND period = ${period} AND starts_on = ${window.startsOn}::date`);
        if (existing.length) continue;
        const follows = await listFollows(database, schedule.project_id);
        if (!follows.length) continue;

        if (loaded?.window.from !== window.from || loaded.window.until !== window.until) loaded = { window, events: await loadPeriod(database, window) };
        const content = await buildContent(database, follows, window, loaded.events);
        const summary = await summarizer.summarize(content, window);
        const queued = await save(database, schedule, window, content, summary, siteUrl);
        if (queued === null) continue;
        run.made++;
        run.messages += queued;
      } catch (error) {
        // One project's failure must not cost the others their report. The next run tries it again.
        run.failed++;
        console.error(`[reports] ${period} report for project ${schedule.project_id} failed:`, error);
      }
    }
  }
  for (const period of REPORT_PERIODS) {
    await database.execute(sql`DELETE FROM reports WHERE period = ${period} AND created_at < now() - make_interval(days => ${RETENTION_DAYS[period]})`);
  }
  return run;
}

/** Stores the report and queues its messages. Returns how many, or null if another run made the report first. */
async function save(database: Database, project: { project_id: string; name: string }, window: Window, content: ReportContent, summary: ReportSummary, siteUrl: string): Promise<number | null> {
  return database.transaction(async (db: Executor) => {
    const { rows } = await db.execute(sql`
      INSERT INTO reports (project_id, period, timezone, starts_on, ends_on, content, summary)
      VALUES (${project.project_id}::uuid, ${window.period}, ${window.timezone}, ${window.startsOn}::date, ${window.endsOn}::date, ${JSON.stringify(content)}::jsonb, ${JSON.stringify(summary)}::jsonb)
      ON CONFLICT (project_id, period, starts_on) DO NOTHING RETURNING id`);
    if (!rows[0]) return null;
    // A quiet day is not worth a message; a quiet week is, so people know the report still runs.
    if (window.period === 'daily' && !hasNews(content)) return 0;
    const { rows: channels } = await db.execute(sql`
      SELECT id, user_id FROM notification_channels WHERE project_id = ${project.project_id}::uuid AND enabled AND confirmed_at IS NOT NULL ORDER BY created_at`);
    const message = reportMessage({ id: rows[0].id, ...window, content, summary }, { id: project.project_id, name: project.name }, siteUrl);
    for (const channel of channels) await queueAlert(db, channel, randomUUID(), message);
    return channels.length;
  });
}
