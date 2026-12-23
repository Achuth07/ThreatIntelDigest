import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { useTestDb } from '../helpers/db.js';
import { ADMIN, OTHER_USER } from '../helpers/seed.js';
import { getDb } from '../../server/db.js';
import { addFollow } from '../../server/follows.js';
import { createChannel, processDueRetries, setNotificationIoForTests } from '../../server/notifications/service.js';
import { createProject, ensureDefaultProject, resolveProject, updateProject } from '../../server/projects.js';
import { lastFullPeriod } from '../../server/reports/content.js';
import { runReports } from '../../server/reports/run.js';
import { getReport, getReportSettings, listReports, saveReportSettings } from '../../server/reports/store.js';
import { Summarizer } from '../../server/reports/summary.js';

// Scheduled project reports (WHA-90), against the in-process Postgres with the shared seed: FortiOS
// (product 1) has CVE-2024-0001, in KEV; Apache HTTP Server (2) has CVE-2024-0002 and CVE-2024-0003.

const testDb = useTestDb();
const db = () => getDb() as any;
const SITE = 'https://site.test';
const NOW = new Date('2026-12-23T09:00:00Z'); // a Wednesday: the last full week is 14 to 20 December
const posts: any[] = [];
process.env.NOTIFICATION_ENCRYPTION_KEY ??= Buffer.alloc(32, 7).toString('base64');

beforeEach(async () => {
  posts.length = 0;
  setNotificationIoForTests({
    transport: { async post(_url, body) { posts.push(JSON.parse(body)); return { ok: true, status: 200, retryable: false }; } },
    resolver: async () => [{ address: '93.184.216.34', family: 4 }],
  });
  await testDb.pg.exec(`DELETE FROM cve_change_events; UPDATE known_exploited_vulnerabilities SET created_at = '2024-03-05', due_date = '2024-03-26' WHERE cve_id = 'CVE-2024-0001';
    UPDATE articles SET created_at = '2024-03-04', published_at = '2024-03-04';`);
});
afterAll(() => setNotificationIoForTests(null));

const project = async (userId = ADMIN.id) => (await ensureDefaultProject(db(), userId)).id;
const change = (cve: string, types: string[], at: string) => testDb.pg.query(`
  INSERT INTO cve_change_events (id, cve_id, event_name, types, change_types, created_at, recorded_at) VALUES (gen_random_uuid(), $1, 'Test', '{}', $2, $3, $3)`, [cve, types, at]);
const run = (now = NOW, summarizer = new Summarizer(undefined)) => runReports(db(), SITE, summarizer, now);
const latest = async (projectId: string) => getReport(db(), projectId, (await listReports(db(), projectId))[0].id);

describe('periods', () => {
  it('are full days and Monday-to-Sunday weeks in the timezone, across clock changes', async () => {
    const period = async (...[p, tz, now]: ['daily' | 'weekly', string, string]) => {
      const w = await lastFullPeriod(db(), p, tz, new Date(now));
      return [w.startsOn, w.endsOn, new Date(w.from).toISOString(), new Date(w.until).toISOString()];
    };
    expect(await period('weekly', 'UTC', '2026-12-23T09:00:00Z')).toEqual(['2026-12-14', '2026-12-20', '2026-12-14T00:00:00.000Z', '2026-12-21T00:00:00.000Z']);
    // 19:00 UTC is already the 24th in Kolkata.
    expect(await period('daily', 'Asia/Kolkata', '2026-12-23T19:00:00Z')).toEqual(['2026-12-23', '2026-12-23', '2026-12-22T18:30:00.000Z', '2026-12-23T18:30:00.000Z']);
    // The day New York's clocks went back had 25 hours.
    expect(await period('daily', 'America/New_York', '2026-11-02T12:00:00Z')).toEqual(['2026-11-01', '2026-11-01', '2026-11-01T04:00:00.000Z', '2026-11-02T05:00:00.000Z']);
  });
});

describe('report job', () => {
  it('makes a correct weekly report once, and sends it to the project channels', async () => {
    const id = await project();
    await addFollow(db(), ADMIN.id, id, { type: 'product', target: '1' });
    await addFollow(db(), ADMIN.id, id, { type: 'product', target: '2' });
    await addFollow(db(), ADMIN.id, id, { type: 'actor', target: 'test-panda' });
    await createChannel(db(), { id: ADMIN.id, email: 'x@test.local', google: false }, { projectId: id, type: 'webhook', name: 'SIEM', url: 'https://hooks.example.com/in' }, SITE);
    await saveReportSettings(db(), id, { daily: false, weekly: true, timezone: 'UTC' });
    await change('CVE-2024-0002', ['cvss'], '2026-12-14T00:00:01Z');
    await change('CVE-2024-0001', ['kev_updated', 'cvss'], '2026-12-20T23:59:59Z');
    await change('CVE-2024-0003', ['cvss'], '2026-12-21T00:00:01Z'); // this week, not last
    await change('CVE-2024-0004', ['cvss'], '2026-12-16T00:00:00Z'); // not followed
    await testDb.pg.exec(`UPDATE known_exploited_vulnerabilities SET due_date = '2026-12-19' WHERE cve_id = 'CVE-2024-0001';
      UPDATE articles SET created_at = '2026-12-17', published_at = '2026-12-17' WHERE url = 'https://news.example/fortios-exploited'`);

    expect(await run()).toEqual({ made: 1, messages: 1, failed: 0 });
    const report = await latest(id);
    expect(report).toMatchObject({ period: 'weekly', startsOn: '2026-12-14', endsOn: '2026-12-20', timezone: 'UTC' });
    expect(report.content.counts).toEqual({ cves: 2, newCves: 0, critical: 2, kevAdded: 0, due: 1, news: 1 });
    expect(report.content.cves.map(c => c.id)).toEqual(['CVE-2024-0001', 'CVE-2024-0002']);
    expect(report.content.due).toMatchObject([{ id: 'CVE-2024-0001', dueDate: '2026-12-19' }]);
    expect(report.content.news[0]).toMatchObject({ title: 'FortiOS bug "exploited"', matched: ['Test Panda'] });
    expect(report.content.actors).toEqual([{ slug: 'test-panda', name: 'Test Panda', followed: true, stories: 1, cves: ['CVE-2024-0001'] }]);
    const named = [report.summary.overview, ...report.summary.points].join(' ').match(/CVE-\d{4}-\d+/g)!;
    for (const cve of named) expect(report.content.cves.map(c => c.id)).toContain(cve);

    await processDueRetries(db(), SITE);
    expect(posts).toHaveLength(1);
    expect(posts[0]).toMatchObject({ type: 'report.ready', data: { report_id: report.id, url: `${SITE}/projects/${id}/reports?report=${report.id}`, counts: { cves: 2 } } });
    // Running again, or twice at once, makes and sends nothing more.
    expect(await run()).toEqual({ made: 0, messages: 0, failed: 0 });
    await Promise.all([run(new Date('2026-12-28T09:00:00Z')), run(new Date('2026-12-28T09:00:00Z'))]);
    expect(await listReports(db(), id)).toHaveLength(2);
  });

  it('sends only its own data to the model, never the project name', async () => {
    const team = await createProject(db(), ADMIN.id, { name: 'Secret client' });
    await addFollow(db(), ADMIN.id, team.id, { type: 'product', target: '2' });
    await saveReportSettings(db(), team.id, { daily: true, weekly: false, timezone: 'UTC' });
    await change('CVE-2024-0002', ['cvss'], '2026-12-22T10:00:00Z');
    let sent = '';
    const summarizer = new Summarizer('key', async (_url, init) => {
      sent = String(init.body);
      return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ themes: 'Apache stands out.', notes: ['Command injection in Apache HTTP Server.'], news: '' }) } }] }));
    });
    expect(await run(NOW, summarizer)).toMatchObject({ made: 1 });
    expect((await latest(team.id)).summary).toMatchObject({ source: 'ai', points: ['CVE-2024-0002 (CVSS 9.9): Command injection in Apache HTTP Server.'] });
    expect(sent).toContain('Command injection');
    expect(sent).not.toMatch(/Secret client|test\.local/);
  });

  it('skips paused projects, projects that follow nothing, and messages about a quiet day', async () => {
    const quiet = await project();
    await addFollow(db(), ADMIN.id, quiet, { type: 'product', target: '1' });
    await createChannel(db(), { id: ADMIN.id, email: 'x@test.local', google: false }, { projectId: quiet, type: 'webhook', name: 'SIEM', url: 'https://hooks.example.com/in' }, SITE);
    const paused = await createProject(db(), ADMIN.id, { name: 'Paused' });
    await addFollow(db(), ADMIN.id, paused.id, { type: 'product', target: '1' });
    await updateProject(db(), ADMIN.id, paused.id, { active: false });
    const bare = await createProject(db(), ADMIN.id, { name: 'Bare' });
    for (const id of [quiet, paused.id, bare.id]) await saveReportSettings(db(), id, { daily: true, weekly: false, timezone: 'UTC' });
    expect(await run()).toEqual({ made: 1, messages: 0, failed: 0 });
    expect((await latest(quiet)).summary.overview).toBe('Nothing new matched what this project follows on the day.');
    // Just after midnight a sync may still be writing.
    expect(await run(new Date('2026-12-24T00:01:00Z'))).toMatchObject({ made: 0 });
  });

  it('carries on when one project fails', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const id = await project();
    const other = await project(OTHER_USER.id);
    for (const p of [id, other]) {
      await addFollow(db(), ADMIN.id, p, { type: 'product', target: '1' });
      await saveReportSettings(db(), p, { daily: true, weekly: false, timezone: 'UTC' });
    }
    await testDb.pg.query(`UPDATE report_schedules SET timezone = 'Nowhere/Land' WHERE project_id = $1`, [id]);
    expect(await run()).toMatchObject({ made: 1, failed: 1 });
    error.mockRestore();
  });
});

describe('reading reports', () => {
  it('has settings per project, and keeps reports inside their project', async () => {
    const mine = await project();
    const theirs = await project(OTHER_USER.id);
    expect(await getReportSettings(db(), mine)).toEqual({ daily: false, weekly: false, timezone: 'UTC' });
    await expect(saveReportSettings(db(), mine, { daily: true, weekly: true, timezone: 'Nowhere/Land' })).rejects.toMatchObject({ status: 400, field: 'timezone' });
    await saveReportSettings(db(), mine, { daily: true, weekly: false, timezone: 'Europe/London' });
    expect(await getReportSettings(db(), mine)).toEqual({ daily: true, weekly: false, timezone: 'Europe/London' });
    await addFollow(db(), ADMIN.id, mine, { type: 'product', target: '1' });
    await run();
    const [{ id }] = await listReports(db(), mine);
    await expect(getReport(db(), theirs, id)).rejects.toMatchObject({ status: 404 });
    await expect(getReport(db(), mine, 'nope')).rejects.toMatchObject({ status: 404 });
    await expect(resolveProject(db(), OTHER_USER.id, mine, 'project:view')).rejects.toMatchObject({ status: 404 });
  });
});
