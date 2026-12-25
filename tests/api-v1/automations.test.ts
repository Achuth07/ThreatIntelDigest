import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { useTestDb } from '../helpers/db.js';
import { ADMIN, OTHER_USER } from '../helpers/seed.js';
import { getDb } from '../../server/db.js';
import { addFollow } from '../../server/follows.js';
import { previewAutomation, runAutomations } from '../../server/automations/engine.js';
import { createAutomation, deleteAutomation, listAutomations, listExecutions, updateAutomation, validateDefinition } from '../../server/automations/store.js';
import { createChannel, processDueRetries, setNotificationIoForTests, updateChannel } from '../../server/notifications/service.js';
import { createProject, ensureDefaultProject, resolveProject, updateProject } from '../../server/projects.js';
import { checkPreviewDefinition } from '../../server/automations/store.js';
import { checkDefinition, type AutomationDefinition, type Condition, type Trigger } from '../../shared/automations.js';

// When-if-then automations (WHA-95), against the in-process Postgres with the shared seed: FortiOS
// (product 1) has CVE-2024-0001 (CVSS 10, in KEV, due 2024-03-26, ransomware Known); Apache HTTP
// Server (2) has CVE-2024-0002 (CVSS 9.9) and CVE-2024-0003 (CVSS 7.5).

const testDb = useTestDb();
const db = () => getDb() as any;
const SITE = 'https://site.test';
const posts: any[] = [];
process.env.NOTIFICATION_ENCRYPTION_KEY ??= Buffer.alloc(32, 7).toString('base64');

beforeEach(async () => {
  posts.length = 0;
  setNotificationIoForTests({
    transport: { async post(_url, body) { posts.push(JSON.parse(body)); return { ok: true, status: 200, retryable: false }; } },
    resolver: async () => [{ address: '93.184.216.34', family: 4 }],
  });
  await testDb.pg.exec(`DELETE FROM cve_change_events; DELETE FROM automation_executions; DELETE FROM automations; DELETE FROM automation_state;
    UPDATE known_exploited_vulnerabilities SET created_at = now() - interval '60 days';
    UPDATE articles SET created_at = now() - interval '60 days';`);
});
afterAll(() => setNotificationIoForTests(null));

const start = (ago = '1 hour') => testDb.pg.exec(`INSERT INTO automation_state (id, watermark) VALUES (1, now() - interval '${ago}') ON CONFLICT (id) DO UPDATE SET watermark = EXCLUDED.watermark`);
const project = async (userId = ADMIN.id) => (await ensureDefaultProject(db(), userId)).id;
const webhook = async (projectId: string, name = 'SIEM', userId = ADMIN.id) =>
  (await createChannel(db(), { id: userId, email: 'x@test.local', google: false }, { projectId, type: 'webhook', name, url: 'https://hooks.example.com/in' }, SITE)).row;
const change = (cve: string, types: string[], ago = '10 minutes') => testDb.pg.exec(`
  INSERT INTO cve_change_events (id, cve_id, event_name, types, change_types, created_at, recorded_at)
  VALUES (gen_random_uuid(), '${cve}', 'Test', '{}', '{${types.join(',')}}', now(), now() - interval '${ago}')`);
const follow = async (projectId: string, request: Record<string, string>) => {
  await addFollow(db(), ADMIN.id, projectId, request);
  await testDb.pg.exec(`UPDATE subscriptions SET created_at = now() - interval '30 days'`);
};
const rule = (channelId: string, trigger: Trigger, conditions: Condition[][] = []): AutomationDefinition => ({ version: 1, trigger, conditions, actions: [{ type: 'notify', channelId }] });
// An automation that has existed for a day, so the test's events are after it was made.
const make = async (projectId: string, definition: AutomationDefinition, name = 'Rule') => {
  const automation = await createAutomation(db(), ADMIN.id, projectId, { name, definition }, 'free');
  await testDb.pg.exec(`UPDATE automations SET active_since = now() - interval '1 day' WHERE id = '${automation.id}'`);
  return automation;
};
const run = async (now = new Date()) => { const result = await runAutomations(db(), SITE, now); await processDueRetries(db(), SITE); return result; };
// Runs the engine and returns what it queued, before it is sent (a sent message's text is cleared).
const queued = async () => {
  const result = await runAutomations(db(), SITE);
  const { rows } = await testDb.pg.query<{ message: any }>(`SELECT message FROM notification_deliveries WHERE status = 'retrying' ORDER BY created_at DESC LIMIT 1`);
  await processDueRetries(db(), SITE);
  return { result, message: rows[0]?.message };
};
const sentCves = () => posts.flatMap(p => p.data.matches.map((m: any) => m.cve_id));

describe('automation engine', () => {
  it('"If a CVE enters KEV and affects this project, send to the channel" runs once and records what it did', async () => {
    const id = await project(); const channel = await webhook(id);
    await follow(id, { type: 'product', target: '1' });
    const automation = await make(id, rule(channel.id, { type: 'kev_added' }), 'KEV in my stack');
    await start();
    await testDb.pg.exec(`UPDATE known_exploited_vulnerabilities SET created_at = now() - interval '10 minutes' WHERE cve_id = 'CVE-2024-0001'`);

    expect(await run()).toMatchObject({ automations: 1, matches: 1, messages: 1 });
    expect(posts).toHaveLength(1);
    expect(posts[0]).toMatchObject({ type: 'automation.triggered', data: { automation: 'KEV in my stack', trigger: 'kev_added', total: 1, matches: [{ cve_id: 'CVE-2024-0001', cvss: 10, kev: true, ransomware: true }] } });
    const history = await listExecutions(db(), id);
    expect(history).toMatchObject([{ automationName: 'KEV in my stack', trigger: 'kev_added', cveId: 'CVE-2024-0001', results: [{ action: 'notify', status: 'queued', detail: 'Sent to SIEM' }] }]);
    expect((await listAutomations(db(), id))[0]).toMatchObject({ id: automation.id, executions: 1 });
    expect((await listAutomations(db(), id))[0].lastTriggeredAt).not.toBeNull();

    // Nothing the second time, even if the watermark is lost.
    expect(await run()).toMatchObject({ matches: 0, messages: 0 });
    await start(); await run();
    expect(posts).toHaveLength(1);
  });

  it('only sets the starting point on the first run', async () => {
    const id = await project(); const channel = await webhook(id);
    await follow(id, { type: 'product', target: '2' });
    await make(id, rule(channel.id, { type: 'cvss' }));
    await change('CVE-2024-0002', ['cvss']);
    expect(await run()).toMatchObject({ initialised: true, matches: 0 });
    expect(posts).toHaveLength(0);
  });

  it('applies OR groups of AND conditions to CVSS, vendor and age', async () => {
    const id = await project(); const channel = await webhook(id);
    await follow(id, { type: 'product', target: '2' });
    await start();
    await change('CVE-2024-0002', ['cvss']); // 9.9, apache
    await change('CVE-2024-0003', ['cvss']); // 7.5, apache
    await make(id, rule(channel.id, { type: 'cvss' }, [[{ field: 'cvss', op: 'gte', value: 9 }], [{ field: 'epss', op: 'lte', value: 0.02 }, { field: 'vendor', op: 'in', value: ['apache'] }]]), 'High or unlikely');
    await make(id, rule(channel.id, { type: 'cvss' }, [[{ field: 'cvss', op: 'gte', value: 9 }, { field: 'kev', op: 'is', value: true }]]), 'High and in KEV');
    await make(id, rule(channel.id, { type: 'cvss' }, [[{ field: 'age_days', op: 'lte', value: 30 }]]), 'Recent only');
    await run();
    // 0002 passes the first group, 0003 the second (EPSS 0.01, vendor apache). Neither is in KEV; both are older than 30 days.
    expect(posts.map(p => [p.data.automation, p.data.matches.map((m: any) => m.cve_id).sort()])).toEqual([['High or unlikely', ['CVE-2024-0002', 'CVE-2024-0003']]]);
  });

  it('ignores CVEs outside the project, and events from before the automation existed', async () => {
    const id = await project(); const channel = await webhook(id);
    await follow(id, { type: 'product', target: '2' });
    await start();
    await change('CVE-2024-0001', ['cvss']); // FortiOS: not followed
    await change('CVE-2024-0002', ['cvss']);
    const automation = await make(id, rule(channel.id, { type: 'cvss' }));
    await testDb.pg.exec(`UPDATE automations SET active_since = now() - interval '5 minutes' WHERE id = '${automation.id}'`); // after the events
    await run();
    expect(posts).toHaveLength(0);
    await testDb.pg.exec(`UPDATE automations SET active_since = now() - interval '1 day' WHERE id = '${automation.id}'`);
    await start(); await run();
    expect(sentCves()).toEqual(['CVE-2024-0002']);
  });

  it('does not use a follow made after the event', async () => {
    const id = await project(); const channel = await webhook(id);
    await start();
    await change('CVE-2024-0002', ['cvss']);
    await addFollow(db(), ADMIN.id, id, { type: 'product', target: '2' }); // follows now, so the event is older
    await make(id, rule(channel.id, { type: 'cvss' }));
    await run();
    expect(posts).toHaveLength(0);
  });

  it('acts when a KEV due date comes within the chosen days, once', async () => {
    const id = await project(); const channel = await webhook(id);
    await follow(id, { type: 'product', target: '1' });
    await make(id, rule(channel.id, { type: 'kev_due_soon', days: 3 }, [[{ field: 'ransomware', op: 'is', value: true }]]), 'Due soon');
    await start();
    const dueIn = (days: number) => testDb.pg.exec(`UPDATE known_exploited_vulnerabilities SET due_date = current_date + ${days} WHERE cve_id = 'CVE-2024-0001'`);
    await dueIn(6);
    expect((await run()).matches).toBe(0); // 6 days away
    await dueIn(2);
    const { result, message } = await queued();
    expect(result.matches).toBe(1);
    expect(message.items[0].detail).toContain('CISA due date');
    expect(message.items[0].detail).toContain('(in 2 days)');
    expect((await run()).matches).toBe(0); // the same due date does not act again
    await dueIn(-1);
    expect((await run()).matches).toBe(0); // past due
    expect(posts).toHaveLength(1);
  });

  it('acts on news that covers a CVE in the project', async () => {
    const id = await project(); const channel = await webhook(id);
    await follow(id, { type: 'product', target: '1' });
    await make(id, rule(channel.id, { type: 'news_coverage' }));
    await start();
    await testDb.pg.exec(`UPDATE article_cves SET source = 'Bleeping Computer', created_at = now() - interval '10 minutes', published_at = now() - interval '1 hour' WHERE article_url = 'https://news.example/fortios-exploited'`);
    const { message } = await queued();
    expect(posts).toHaveLength(1);
    expect(posts[0].data.matches[0].cve_id).toBe('CVE-2024-0001');
    expect(message.items[0].detail).toContain('Bleeping Computer: FortiOS bug exploited');
  });

  it('records a skipped result when the channel is paused, and runs nothing for paused or disabled ones', async () => {
    const id = await project(); const channel = await webhook(id);
    await follow(id, { type: 'product', target: '2' });
    const automation = await make(id, rule(channel.id, { type: 'cvss' }));
    await start();
    await change('CVE-2024-0002', ['cvss']);
    await updateChannel(db(), (await import('../../server/notifications/service.js').then(m => m.getChannel(db(), ADMIN.id, channel.id)))!, { enabled: false });
    expect(await run()).toMatchObject({ matches: 1, messages: 0 });
    expect(posts).toHaveLength(0);
    expect((await listExecutions(db(), id))[0].results).toMatchObject([{ status: 'skipped', detail: expect.stringContaining('paused') }]);

    await change('CVE-2024-0003', ['cvss'], '5 minutes');
    await updateAutomation(db(), id, automation.id, { enabled: false }, 'free');
    await start(); expect((await run()).matches).toBe(0);
    await updateAutomation(db(), id, automation.id, { enabled: true }, 'free');
    // A paused project runs nothing. (The default project cannot be paused, so use another.)
    const paused = await createProject(db(), ADMIN.id, { name: 'Paused' }); const pausedHook = await webhook(paused.id, 'Paused hook');
    await addFollow(db(), ADMIN.id, paused.id, { type: 'product', target: '2' });
    await updateAutomation(db(), id, automation.id, { enabled: false }, 'free');
    await make(paused.id, rule(pausedHook.id, { type: 'cvss' }));
    await updateProject(db(), ADMIN.id, paused.id, { active: false });
    await start(); expect((await run()).automations).toBe(0);
  });

  it('cannot cause a loop: it writes no change events, and one run changes nothing it reads', async () => {
    const id = await project(); const channel = await webhook(id);
    await follow(id, { type: 'product', target: '2' });
    await make(id, rule(channel.id, { type: 'cvss' }));
    await start();
    await change('CVE-2024-0002', ['cvss']);
    const before = (await testDb.pg.query<{ n: number }>('SELECT count(*)::int AS n FROM cve_change_events')).rows[0].n;
    await run(); await run(); await start(); await run();
    expect((await testDb.pg.query<{ n: number }>('SELECT count(*)::int AS n FROM cve_change_events')).rows[0].n).toBe(before);
    expect(posts).toHaveLength(1);
  });
});

describe('dry-run', () => {
  it('lists what would have matched in the last week, without recording or sending anything', async () => {
    const id = await project(); const channel = await webhook(id);
    await follow(id, { type: 'product', target: '2' });
    await change('CVE-2024-0002', ['cvss'], '2 days');
    await change('CVE-2024-0003', ['cvss'], '3 days');
    await change('CVE-2024-0002', ['description'], '4 days');
    await change('CVE-2024-0003', ['cvss'], '9 days'); // older than a week
    const preview = await previewAutomation(db(), id, rule(channel.id, { type: 'cvss' }, [[{ field: 'cvss', op: 'gte', value: 9 }]]));
    expect(preview.total).toBe(1);
    expect(preview.matches).toMatchObject([{ cveId: 'CVE-2024-0002', trigger: 'cvss', cvss: 9.9, kev: false }]);
    expect((await previewAutomation(db(), id, rule(channel.id, { type: 'cvss' }))).total).toBe(2);
    expect(posts).toHaveLength(0);
    expect(await listExecutions(db(), id)).toEqual([]);
  });
});

describe('definitions and limits', () => {
  const CHANNEL = '11111111-1111-4111-8111-111111111111';
  const check = (definition: any, groups = 3) => checkDefinition(definition, groups);

  it('accepts a valid definition as a clean copy, and rejects the invalid', () => {
    const ok = check({ version: 1, trigger: { type: 'kev_due_soon', days: 7, extra: 1 }, conditions: [[{ field: 'cvss', op: 'gte', value: 7, junk: true }]], actions: [{ type: 'notify', channelId: CHANNEL, x: 1 }, { type: 'notify', channelId: CHANNEL }] });
    expect(ok).toEqual({ ok: true, definition: { version: 1, trigger: { type: 'kev_due_soon', days: 7 }, conditions: [[{ field: 'cvss', op: 'gte', value: 7 }]], actions: [{ type: 'notify', channelId: CHANNEL }] } });
    const bad = (definition: any, field: string, groups?: number) => expect(check(definition, groups)).toMatchObject({ ok: false, field });
    const base = { version: 1, trigger: { type: 'cvss' }, conditions: [], actions: [{ type: 'notify', channelId: CHANNEL }] };
    bad({ ...base, version: 2 }, 'version');
    bad({ ...base, trigger: { type: 'nope' } }, 'trigger');
    bad({ ...base, trigger: { type: 'kev_due_soon' } }, 'trigger');
    bad({ ...base, trigger: { type: 'kev_due_soon', days: 99 } }, 'trigger');
    bad({ ...base, conditions: [[{ field: 'cvss', op: 'gte', value: 11 }]] }, 'conditions');
    bad({ ...base, conditions: [[{ field: 'assignee', op: 'is', value: 'me' }]] }, 'conditions');
    bad({ ...base, conditions: [[]] }, 'conditions');
    bad({ ...base, conditions: [[{ field: 'kev', op: 'is', value: 'yes' }]] }, 'conditions');
    bad({ ...base, conditions: [[{ field: 'vendor', op: 'in', value: [] }]] }, 'conditions');
    bad({ ...base, conditions: [[{ field: 'cvss', op: 'gte', value: 1 }], [{ field: 'cvss', op: 'gte', value: 2 }]] }, 'conditions', 1);
    bad({ ...base, actions: [] }, 'actions');
    bad({ ...base, actions: [{ type: 'assign' }] }, 'actions');
    bad({ ...base, actions: [1, 2, 3, 4].map(n => ({ type: 'notify', channelId: `${n}`.repeat(8) + '-1111-4111-8111-111111111111' })) }, 'actions');
  });

  it('keeps automations to the project, and to the plan limits', async () => {
    const id = await project(); const channel = await webhook(id);
    const other = await createProject(db(), ADMIN.id, { name: 'Other' }); const foreign = await webhook(other.id, 'Elsewhere');
    await expect(createAutomation(db(), ADMIN.id, id, { name: 'x', definition: rule(foreign.id, { type: 'cvss' }) }, 'free')).rejects.toMatchObject({ status: 400, field: 'actions' });
    await expect(createAutomation(db(), ADMIN.id, id, { name: '  ', definition: rule(channel.id, { type: 'cvss' }) }, 'free')).rejects.toMatchObject({ field: 'name' });
    for (let i = 0; i < 10; i++) await createAutomation(db(), ADMIN.id, id, { name: `Rule ${i}`, definition: rule(channel.id, { type: 'cvss' }) }, 'free');
    await expect(createAutomation(db(), ADMIN.id, id, { name: 'Eleventh', definition: rule(channel.id, { type: 'cvss' }) }, 'free')).rejects.toMatchObject({ status: 409 });
    await expect(validateDefinition(db(), id, rule(foreign.id, { type: 'cvss' }), 'free')).rejects.toMatchObject({ field: 'actions' });
    const [first] = await listAutomations(db(), id);
    await expect(updateAutomation(db(), other.id, first.id, { enabled: false }, 'free')).rejects.toMatchObject({ status: 404 });
    await expect(deleteAutomation(db(), other.id, first.id)).rejects.toMatchObject({ status: 404 });
    await deleteAutomation(db(), id, first.id);
    expect(await listAutomations(db(), id)).toHaveLength(9);
  });

  it('turning an automation back on starts from now, and deleting a project removes its automations and history', async () => {
    const id = await project(); const channel = await webhook(id);
    const automation = await make(id, rule(channel.id, { type: 'cvss' }));
    await updateAutomation(db(), id, automation.id, { enabled: false }, 'free');
    await updateAutomation(db(), id, automation.id, { enabled: true }, 'free');
    const { rows: [row] } = await testDb.pg.query<{ recent: boolean }>(`SELECT active_since > now() - interval '1 minute' AS recent FROM automations WHERE id = $1`, [automation.id]);
    expect(row.recent).toBe(true);
    const other = await createProject(db(), ADMIN.id, { name: 'Gone' });
    const hook = await webhook(other.id, 'Gone hook');
    await make(other.id, rule(hook.id, { type: 'cvss' }));
    const { deleteProject } = await import('../../server/projects.js');
    await deleteProject(db(), ADMIN.id, other.id);
    expect((await testDb.pg.query('SELECT 1 FROM automations WHERE project_id = $1', [other.id])).rows).toHaveLength(0);
  });

  it('is managed only by people who can see the project', async () => {
    const id = await project();
    await expect(resolveProject(db(), OTHER_USER.id, id, 'project:manage')).rejects.toMatchObject({ status: expect.any(Number) });
  });

  it('accepts a dry-run definition whose channel does not exist yet', () => {
    const definition = { version: 1, trigger: { type: 'kev_added' }, conditions: [], actions: [{ type: 'notify', channelId: '00000000-0000-0000-0000-000000000000' }] };
    expect(checkPreviewDefinition(definition, 'free').trigger.type).toBe('kev_added');
    expect(() => checkPreviewDefinition({ ...definition, trigger: { type: 'nope' } }, 'free')).toThrow();
  });
});
