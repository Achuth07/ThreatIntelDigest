import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { useTestDb } from '../helpers/db.js';
import { call, sessionToken } from '../helpers/request.js';
import { ADMIN, ARTICLE_ID, OTHER_USER } from '../helpers/seed.js';
import { getDb } from '../../server/db.js';
import { addFollow } from '../../server/follows.js';
import { ensureDefaultProject } from '../../server/projects.js';
import { MAX_ITEMS, buildMessage, queueAlerts } from '../../server/notifications/alerts.js';
import { saveAlertSettings } from '../../server/notifications/alert-settings.js';
import { discordPayload, slackPayload, teamsPayload } from '../../server/notifications/channels.js';
import { notificationEmail, type OutgoingEmail } from '../../server/notifications/email.js';
import { createChannel, failInterrupted, listChannels, processDueRetries, setNotificationIoForTests, syncAccountEmail, unsubscribeChannel, updateChannel } from '../../server/notifications/service.js';
import { DEFAULT_ALERT_SETTINGS } from '../../shared/alerts.js';

// The alert engine (WHA-82): what gets sent, and that nothing is sent twice. No message leaves the
// process: webhooks and email go to recorders.

const testDb = useTestDb();
const db = () => getDb() as any;
const SITE = 'https://www.whatcyber.com';
const posts: any[] = [];
const emails: OutgoingEmail[] = [];
let ok = true;

beforeEach(async () => {
  posts.length = 0; emails.length = 0; ok = true;
  setNotificationIoForTests({
    transport: { async post(_url, body) { posts.push(JSON.parse(body)); return ok ? { ok: true, status: 200, retryable: false } : { ok: false, status: 503, error: 'HTTP 503', retryable: true }; } },
    email: async email => { emails.push(email); return { ok: true, status: 200, retryable: false }; },
    resolver: async () => [{ address: '93.184.216.34', family: 4 }],
  });
  await testDb.pg.exec(`DELETE FROM cve_change_events; DELETE FROM known_exploited_vulnerabilities WHERE cve_id = 'CVE-2024-0002';
    UPDATE known_exploited_vulnerabilities SET created_at = now() - interval '60 days';
    UPDATE articles SET created_at = now() - interval '60 days';`);
});
afterAll(() => setNotificationIoForTests(null));

const start = (ago = '1 hour') => testDb.pg.exec(`INSERT INTO alert_state (id, watermark) VALUES (1, now() - interval '${ago}') ON CONFLICT (id) DO UPDATE SET watermark = EXCLUDED.watermark`);
// Follows and channels go in the user's default project unless a test says otherwise.
const project = async (userId = ADMIN.id) => (await ensureDefaultProject(db(), userId)).id;
const webhook = async (userId = ADMIN.id, name = 'SIEM', projectId?: string) =>
  (await createChannel(db(), { id: userId, email: 'x@test.local', google: false },
    { projectId: projectId ?? await project(userId), type: 'webhook', name, url: 'https://hooks.example.com/in' }, SITE)).row;
const change = (cve: string, types: string[], ago = '10 minutes') => testDb.pg.exec(`
  INSERT INTO cve_change_events (id, cve_id, event_name, types, change_types, created_at, recorded_at)
  VALUES (gen_random_uuid(), '${cve}', 'Test', '{}', '{${types.join(',')}}', now(), now() - interval '${ago}')`);
// Follows made "long ago", so they are older than the test's events.
const follow = async (request: Record<string, string>, userId = ADMIN.id) => {
  await addFollow(db(), userId, await project(userId), request);
  await testDb.pg.exec(`UPDATE subscriptions SET created_at = now() - interval '30 days'`);
};
const run = async () => { const result = await queueAlerts(db(), SITE); await processDueRetries(db(), SITE); return result; };
const sentCves = () => posts.flatMap(p => p.data.alerts.map((a: any) => a.cve_id));

describe('alert engine', () => {
  it('sends one alert for an update to a followed product, and nothing on the next run', async () => {
    await start(); await webhook(); await follow({ type: 'product', target: '2' });
    await change('CVE-2024-0002', ['cvss']);
    expect(await run()).toMatchObject({ messages: 1, alerts: 1 });
    expect(posts).toHaveLength(1);
    expect(posts[0]).toMatchObject({ type: 'alert.digest', data: { total: 1, alerts: [{ cve_id: 'CVE-2024-0002', change_types: ['cvss'], cvss: 9.9, matched: ['Apache HTTP Server'], url: `${SITE}/cve/CVE-2024-0002` }] } });
    expect(await run()).toMatchObject({ messages: 0 });
    // Even if the watermark is lost, the sent record stops a repeat.
    await start(); await run();
    expect(posts).toHaveLength(1);
  });

  it("sends each project's alerts to that project's channels only, and none for a paused project", async () => {
    const { createProject, updateProject } = await import('../../server/projects.js');
    const { listFollows } = await import('../../server/follows.js');
    const client = await createProject(db(), ADMIN.id, { name: 'Client' });
    await start();
    const own = await webhook(ADMIN.id, 'Default hook');
    const clients = await webhook(ADMIN.id, 'Client hook', client.id);
    await follow({ type: 'product', target: '2' }); // Apache, default project
    await addFollow(db(), ADMIN.id, client.id, { type: 'product', target: '1' }); // FortiOS, client project
    await testDb.pg.exec(`UPDATE subscriptions SET created_at = now() - interval '30 days'`);
    expect((await listFollows(db(), ADMIN.id, client.id)).map(f => f.target)).toEqual(['1']);
    await change('CVE-2024-0002', ['cvss']);
    await change('CVE-2024-0001', ['cvss']);
    await run();
    expect(posts).toHaveLength(2);
    const { rows } = await testDb.pg.query<{ channel_id: string; event_key: string }>(`SELECT channel_id, event_key FROM alert_sent`);
    const cvesOf = (id: string) => rows.filter(r => r.channel_id === id).map(r => r.event_key);
    expect(cvesOf(own.id).join()).toContain('change:');
    expect(cvesOf(own.id)).toHaveLength(1);
    expect(cvesOf(clients.id)).toHaveLength(1);
    expect(posts.map(p => p.data.alerts[0].cve_id).sort()).toEqual(['CVE-2024-0001', 'CVE-2024-0002']);
    const { rows: [ownEvent] } = await testDb.pg.query<{ cve_id: string }>(
      `SELECT e.cve_id FROM alert_sent s JOIN cve_change_events e ON 'change:' || e.id = s.event_key WHERE s.channel_id = $1`, [own.id]);
    expect(ownEvent.cve_id).toBe('CVE-2024-0002');

    await updateProject(db(), ADMIN.id, client.id, { active: false });
    await change('CVE-2024-0001', ['kev']);
    await start('5 minutes'); await run();
    expect(posts).toHaveLength(2);
  });

  it('only sets the starting point on the first run', async () => {
    await webhook(); await follow({ type: 'product', target: '2' });
    await change('CVE-2024-0002', ['cvss']);
    expect(await run()).toMatchObject({ initialised: true, messages: 0 });
    await run();
    expect(posts).toHaveLength(0);
  });

  it('leaves events from the last two minutes for the next run', async () => {
    await start(); await webhook(); await follow({ type: 'product', target: '2' });
    await change('CVE-2024-0002', ['cvss'], '30 seconds');
    await run();
    expect(posts).toHaveLength(0);
    await testDb.pg.exec(`UPDATE cve_change_events SET recorded_at = recorded_at - interval '100 seconds'; UPDATE alert_state SET watermark = watermark - interval '100 seconds'`);
    await run();
    expect(sentCves()).toEqual(['CVE-2024-0002']);
  });

  it('groups everything for a user into one message per channel, a CVE once', async () => {
    await start(); await webhook(); await webhook(ADMIN.id, 'Second');
    await follow({ type: 'vendor', vendor: 'apache' }); await follow({ type: 'product', target: '2' });
    // Different times: change_types follows recorded_at, and two inserts can share a timestamp.
    await change('CVE-2024-0002', ['cvss'], '11 minutes'); await change('CVE-2024-0002', ['products']); await change('CVE-2024-0003', ['new_cve']);
    expect(await run()).toMatchObject({ messages: 2 });
    expect(posts).toHaveLength(2);
    expect(posts[0].data.total).toBe(2);
    expect(posts[0].data.alerts[0]).toMatchObject({ cve_id: 'CVE-2024-0002', change_types: ['cvss', 'products'] });
    expect(posts[0].data.alerts[0].matched.sort()).toEqual(['Apache', 'Apache HTTP Server']);
  });

  it('retries a failed delivery without queueing it again', async () => {
    await start(); await webhook(); await follow({ type: 'product', target: '2' });
    await change('CVE-2024-0002', ['cvss']);
    ok = false; await run(); await run();
    expect(posts).toHaveLength(1);
    ok = true;
    await testDb.pg.exec(`UPDATE notification_deliveries SET next_attempt_at = now()`);
    await run(); await run();
    expect(posts).toHaveLength(2);
    expect(posts[1].id).toBe(posts[0].id);
  });

  it('changes nothing when a run fails half way', async () => {
    await start(); await webhook(); await follow({ type: 'product', target: '2' });
    await change('CVE-2024-0002', ['cvss']);
    await testDb.pg.exec('ALTER TABLE notification_deliveries RENAME TO broken');
    await expect(queueAlerts(db(), SITE)).rejects.toThrow();
    await testDb.pg.exec('ALTER TABLE broken RENAME TO notification_deliveries');
    await run();
    expect(posts).toHaveLength(1);
  });

  it('applies the filters, and lets a KEV addition past the score minimums', async () => {
    await start(); await webhook(); await follow({ type: 'vendor', vendor: 'apache' }); await follow({ type: 'vendor', vendor: 'nagios' });
    await saveAlertSettings(db(), ADMIN.id, { ...DEFAULT_ALERT_SETTINGS, minCvss: 7 });
    await change('CVE-2024-0002', ['cvss']);        // 9.9
    await change('CVE-2024-0003', ['references']);  // not a chosen change
    await change('CVE-2023-0005', ['cvss']);        // CVSS 2.0 of 5.0
    await run();
    expect(sentCves()).toEqual(['CVE-2024-0002']);
    await start('1 hour'); await change('CVE-2023-0005', ['kev_added']); await run();
    expect(sentCves()).toEqual(['CVE-2024-0002', 'CVE-2023-0005']);
    await saveAlertSettings(db(), ADMIN.id, { ...DEFAULT_ALERT_SETTINGS, minEpss: 0.6 });
    await start('1 hour'); await change('CVE-2024-0002', ['cvss']); await run();
    await saveAlertSettings(db(), ADMIN.id, { ...DEFAULT_ALERT_SETTINGS, kevOnly: true });
    await start('1 hour'); await change('CVE-2024-0002', ['cvss']); await run();
    expect(sentCves()).toHaveLength(2);
  });

  it('alerts once for a KEV addition reported by CISA and later by NVD', async () => {
    await start(); await webhook(); await follow({ type: 'kev', target: 'all' }); await follow({ type: 'product', target: '2' });
    await testDb.pg.exec(`INSERT INTO known_exploited_vulnerabilities (cve_id, vendor_project, product, vulnerability_name, date_added, short_description, required_action, due_date, known_ransomware_campaign_use, notes, created_at)
      VALUES ('CVE-2024-0002', 'Apache', 'HTTP Server', 'Apache Injection', now(), 'd', 'a', now(), 'Unknown', '', now() - interval '10 minutes')`);
    await run();
    expect(posts).toHaveLength(1);
    expect(posts[0].data.alerts[0]).toMatchObject({ cve_id: 'CVE-2024-0002', kev: true, change_types: ['kev_added'] });
    await start('1 hour'); await change('CVE-2024-0002', ['kev_added']); await run();
    expect(posts).toHaveLength(1);
  });

  it('matches news to keywords, actors, topics and industries, from curated sources only', async () => {
    await start(); await webhook();
    await follow({ type: 'actor', target: 'test-panda' }); await follow({ type: 'industry', target: 'Energy' });
    await testDb.pg.exec(`INSERT INTO watchlist_items (user_id, keyword, created_at) VALUES (${ADMIN.id}, 'fortios', now() - interval '9 days');
      UPDATE articles SET created_at = now() - interval '10 minutes', published_at = now() - interval '1 hour'`);
    await run();
    expect(posts).toHaveLength(1);
    expect(posts[0].data.alerts).toHaveLength(1);
    expect(posts[0].data.alerts[0]).toMatchObject({ type: 'news', title: 'FortiOS bug "exploited"' });
    expect(posts[0].data.alerts[0].matched.sort()).toEqual(['"fortios"', 'Energy', 'Test Panda'].sort());
    await testDb.pg.exec(`UPDATE articles SET published_at = '2024-03-04T08:00:00' WHERE id = '${ARTICLE_ID}'; DELETE FROM alert_sent`);
    await start(); await run();
    expect(posts).toHaveLength(1); // an old story from a newly added feed is not news
  });

  it('ignores what happened before the follow, other users, and channels that are off', async () => {
    await start(); const channel = await webhook();
    await change('CVE-2024-0002', ['cvss']);
    await addFollow(db(), ADMIN.id, await project(), { type: 'product', target: '2' });
    await follow({ type: 'kev', target: 'all' }, OTHER_USER.id);
    await testDb.pg.exec(`UPDATE subscriptions SET created_at = now() WHERE user_id = ${ADMIN.id}`);
    await run();
    expect(posts).toHaveLength(0);
    await testDb.pg.exec(`UPDATE subscriptions SET created_at = now() - interval '9 days'`);
    await updateChannel(db(), channel, { enabled: false });
    await start(); await run();
    expect(posts).toHaveLength(0);
  });

  it('lists the most urgent and counts the rest in a mass update', async () => {
    await start(); await webhook(); await follow({ type: 'vendor', vendor: 'apache' });
    await testDb.pg.exec(`INSERT INTO vulnerabilities (id, published_date, last_modified_date, vuln_status, cvss_v3_score, weaknesses, vendors, search_vector)
        SELECT 'CVE-2099-' || n, now(), now(), 'Analyzed', '5.0', '{}', '["apache"]', '' FROM generate_series(1000, 1299) n;
      INSERT INTO cve_change_events (id, cve_id, event_name, types, change_types, created_at, recorded_at)
        SELECT gen_random_uuid(), 'CVE-2099-' || n, 'T', '{}', '{cvss}', now(), now() - interval '5 minutes' FROM generate_series(1000, 1299) n`);
    await change('CVE-2024-0002', ['cvss']);
    await run();
    await testDb.pg.exec(`DELETE FROM vulnerabilities WHERE id LIKE 'CVE-2099-%'`);
    expect(posts).toHaveLength(1);
    expect(posts[0].data.total).toBe(301);
    expect(posts[0].data.alerts).toHaveLength(MAX_ITEMS);
    expect(posts[0].data.alerts[0].cve_id).toBe('CVE-2024-0002');
    await run();
    expect(posts).toHaveLength(1); // the ones only counted are not sent later
  });

  it('does not resend a message whose run was killed while sending', async () => {
    await start(); await webhook(); await follow({ type: 'product', target: '2' });
    await change('CVE-2024-0002', ['cvss']); await queueAlerts(db(), SITE);
    await testDb.pg.exec(`UPDATE notification_deliveries SET status = 'pending', next_attempt_at = now() - interval '2 hours'`);
    expect(await failInterrupted(db())).toBe(1);
    await run();
    expect(posts).toHaveLength(0);
  });
});

describe('message size limits', () => {
  const long = Array.from({ length: 40 }, (_, i) => ({
    id: `n${i}`, type: 'news' as const, keys: [`n${i}`], reasons: ['x'.repeat(300)], changes: [],
    news: { key: `n${i}`, at: 0, title: `[a](b)|<!channel> ${'T'.repeat(300)}`, url: `https://news.example/${'u'.repeat(200)}?a=1&b=(2)|3`, source: 'S', text: '', industries: [], actors: [], keywordIds: [] },
  }));
  const message = buildMessage(long, SITE);
  it('stays within what Slack, Discord and Teams accept', () => {
    const slack: any = slackPayload(message);
    expect(slack.blocks.length).toBeLessThanOrEqual(50);
    for (const block of slack.blocks) if (block.text) expect(block.text.text.length).toBeLessThanOrEqual(3000);
    expect(JSON.stringify(slack)).not.toContain('<!channel>');
    const discord: any = discordPayload(message);
    expect(discord.embeds[0].description.length).toBeLessThanOrEqual(4096);
    expect(JSON.stringify(teamsPayload(message)).length).toBeLessThan(28_000);
  });
  it('escapes titles in email', () => {
    const { html } = notificationEmail('a@test.local', message, `${SITE}/u`, 'Mail');
    expect(html).not.toContain('<!channel>');
  });
});

describe('the Watchlist Alerts switch', () => {
  const pref = async (userId: number) => (await testDb.pg.query<any>(`SELECT email_watchlist_alerts AS on FROM user_preferences WHERE user_id = ${userId}`)).rows[0]?.on;
  const setPref = (userId: number, on: boolean) => testDb.pg.exec(`INSERT INTO user_preferences (user_id, email_watchlist_alerts) VALUES (${userId}, ${on}) ON CONFLICT (user_id) DO UPDATE SET email_watchlist_alerts = ${on}`);

  it('creates one email channel, and alerts reach it', async () => {
    await setPref(ADMIN.id, true);
    await syncAccountEmail(db(), ADMIN.id, true, SITE); await syncAccountEmail(db(), ADMIN.id, true, SITE);
    expect(await listChannels(db(), ADMIN.id)).toHaveLength(1);
    await start(); await follow({ type: 'product', target: '2' }); await change('CVE-2024-0002', ['cvss']); await run();
    expect(emails.map(e => e.to)).toEqual([ADMIN.email]);
    expect(emails[0].text).toContain('CVE-2024-0002');
  });

  it('follows the channel when it is unsubscribed or turned back on', async () => {
    await setPref(ADMIN.id, true); await syncAccountEmail(db(), ADMIN.id, true, SITE);
    const [channel] = await listChannels(db(), ADMIN.id);
    await unsubscribeChannel(db(), channel.id);
    expect(await pref(ADMIN.id)).toBe(false);
    await updateChannel(db(), channel, { enabled: true });
    expect(await pref(ADMIN.id)).toBe(true);
    await syncAccountEmail(db(), ADMIN.id, false, SITE);
    expect((await listChannels(db(), ADMIN.id))[0].enabled).toBe(false);
  });

  it('sends nothing to an unconfirmed address except the confirmation', async () => {
    await syncAccountEmail(db(), OTHER_USER.id, true, SITE);
    await start(); await follow({ type: 'product', target: '2' }, OTHER_USER.id); await change('CVE-2024-0002', ['cvss']); await run();
    expect(emails).toHaveLength(1);
    expect(emails[0].text).toContain('/notifications/confirm?token=');
  });
});

describe('/v1/account/alert-settings', () => {
  const put = (body: unknown) => call('/v1/account/alert-settings', { method: 'PUT', token: sessionToken(), body: body as any });
  it('returns defaults, saves, and rejects bad values', async () => {
    const read = async () => (await (await call('/v1/account/alert-settings', { token: sessionToken() })).json()).settings;
    expect(await read()).toEqual(DEFAULT_ALERT_SETTINGS);
    const settings = { minCvss: 7.5, minEpss: 0.1, kevOnly: true, changeTypes: ['cvss', 'ssvc'] };
    expect((await put(settings)).status).toBe(200);
    expect(await read()).toEqual(settings);
    for (const bad of [{ ...settings, minCvss: 11 }, { ...settings, minEpss: 40 }, { ...settings, changeTypes: [] }, { ...settings, changeTypes: ['toString'] }]) {
      expect((await put(bad)).status).toBe(400);
    }
  });
  it('needs a signed-in session', async () => {
    expect((await call('/v1/account/alert-settings', {})).status).toBe(401);
  });
});
