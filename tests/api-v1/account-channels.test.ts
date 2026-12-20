import { createHmac } from 'node:crypto';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { useTestDb } from '../helpers/db.js';
import { apiKey, call, sessionToken } from '../helpers/request.js';
import { ADMIN, OTHER_USER } from '../helpers/seed.js';
import { getDb } from '../../server/db.js';
import { DISABLE_AFTER_FAILURES, MAX_ATTEMPTS, deliver, getChannel, processDueRetries, setNotificationIoForTests } from '../../server/notifications/service.js';
import type { OutgoingEmail } from '../../server/notifications/email.js';
import type { PostResult } from '../../server/notifications/safe-fetch.js';

// Alert channels (WHA-81). Nothing leaves the process: webhooks go to a recording transport,
// email to a recording sender, and DNS to a fake resolver.

const testDb = useTestDb();
const token = () => sessionToken();

const posts: Array<{ url: string; body: string; headers: Record<string, string> }> = [];
const emails: OutgoingEmail[] = [];
let nextResult: () => PostResult = () => ({ ok: true, status: 200, retryable: false });
let dns: Record<string, string> = {};

beforeEach(() => {
  posts.length = 0;
  emails.length = 0;
  nextResult = () => ({ ok: true, status: 200, retryable: false });
  dns = {};
  setNotificationIoForTests({
    transport: { async post(url, body, headers) { posts.push({ url, body, headers }); return nextResult(); } },
    email: async email => { emails.push(email); return nextResult(); },
    resolver: async host => [{ address: dns[host] ?? '93.184.216.34', family: 4 }],
  });
});
afterAll(() => setNotificationIoForTests(null));

const add = (body: Record<string, unknown>) => call('/v1/account/channels', { method: 'POST', token: token(), body });
const SLACK = 'https://hooks.slack.com/services/T000/B000/abcdefSECRET1234';

describe('/v1/account/channels', () => {
  it.each([
    ['slack', { url: SLACK }],
    ['discord', { url: 'https://discord.com/api/webhooks/123456/SECRETdiscord' }],
    ['teams', { url: 'https://prod-01.westus.logic.azure.com/workflows/abc/triggers/manual/paths/invoke?sig=SECRETsig' }],
    ['webhook', { url: 'https://hooks.example.com/whatcyber', headers: [{ name: 'Authorization', value: 'Bearer SECRETheader' }] }],
  ])('adds a %s channel, hides its secrets and passes a test send', async (type, extra) => {
    const created = await add({ type, name: `My ${type}`, ...extra });
    expect(created.status).toBe(201);
    const { channel, signing_secret } = await created.json();
    expect(channel).toMatchObject({ type, enabled: true, confirmed: true, last_status: null });
    if (type === 'webhook') expect(signing_secret).toMatch(/^whsec_/);
    else expect(signing_secret).toBeUndefined();

    const listed = await (await call('/v1/account/channels', { token: token() })).text();
    expect(listed).not.toContain('SECRET');
    const { rows } = await testDb.pg.query<{ config_encrypted: string }>('SELECT config_encrypted FROM notification_channels');
    expect(rows[0].config_encrypted).not.toContain('SECRET');

    const tested = await call(`/v1/account/channels/${channel.id}/test`, { method: 'POST', token: token() });
    expect(tested.status).toBe(200);
    const result = await tested.json();
    expect(result.delivery).toMatchObject({ kind: 'test', status: 'delivered', attempts: 1 });
    expect(result.channel.last_status).toBe('ok');
    expect(posts).toHaveLength(1);
    expect(posts[0].url).toBe((extra as any).url);
  });

  it('signs webhook payloads with the timestamp and sends custom headers', async () => {
    const { channel, signing_secret } = await (await add({ type: 'webhook', name: 'SIEM', url: 'https://hooks.example.com/in', headers: { 'X-Token': 'abc' } })).json();
    await call(`/v1/account/channels/${channel.id}/test`, { method: 'POST', token: token() });
    const [{ body, headers }] = posts;
    expect(headers['X-Token']).toBe('abc');
    expect(headers['WhatCyber-Event']).toBe('notification.test');
    const [, t, v1] = /^t=(\d+),v1=([0-9a-f]{64})$/.exec(headers['WhatCyber-Signature'])!;
    expect(createHmac('sha256', signing_secret).update(`${t}.${body}`).digest('hex')).toBe(v1);
    expect(JSON.parse(body)).toMatchObject({ id: headers['WhatCyber-Delivery'], type: 'notification.test', api_version: expect.any(String) });

    const rotated = await (await call(`/v1/account/channels/${channel.id}/signing-secret`, { method: 'POST', token: token() })).json();
    expect(rotated.signing_secret).not.toBe(signing_secret);
  });

  it.each([
    ['a private literal address', { type: 'webhook', url: 'https://10.0.0.8/hook' }],
    ['a loopback address', { type: 'webhook', url: 'https://[::1]/hook' }],
    ['a name that resolves to a private address', { type: 'webhook', url: 'https://internal.example.com/hook' }],
    ['cloud metadata', { type: 'webhook', url: 'https://metadata.example.com/hook' }],
    ['plain HTTP', { type: 'webhook', url: 'http://hooks.example.com/hook' }],
    ['a Slack channel on another host', { type: 'slack', url: 'https://hooks.example.com/services/x' }],
  ])('rejects %s', async (_label, body) => {
    dns = { 'internal.example.com': '192.168.1.20', 'metadata.example.com': '169.254.169.254' };
    const res = await add({ name: 'Bad', ...body });
    expect(res.status).toBe(400);
    expect((await res.json()).error.details.fields[0].field).toBe('url');
    expect(posts).toHaveLength(0);
  });

  it('confirms an email address before sending to it', async () => {
    const created = await add({ type: 'email', name: 'SOC inbox', email: 'soc@example.org' });
    const { channel, confirmation_sent } = await created.json();
    expect(channel).toMatchObject({ enabled: false, confirmed: false, target: 'soc@example.org' });
    expect(confirmation_sent).toBe(true);
    expect((await call(`/v1/account/channels/${channel.id}/test`, { method: 'POST', token: token() })).status).toBe(409);
    expect((await call(`/v1/account/channels/${channel.id}`, { method: 'PATCH', token: token(), body: { enabled: true } })).status).toBe(409);

    const link = /https?:\/\/[^\s]+\/api\/v1\/notifications\/confirm\?token=[^\s]+/.exec(emails[0].text)![0];
    const path = new URL(link).pathname + new URL(link).search;
    // Opening the link only shows a button; mail scanners that fetch links confirm nothing.
    expect((await call(path)).status).toBe(200);
    expect((await getChannel(getDb() as any, ADMIN.id, channel.id))!.confirmed_at).toBeNull();
    const confirmed = await call(path, { method: 'POST' });
    expect(confirmed.status).toBe(200);
    expect(await confirmed.text()).toContain('Address confirmed');
    expect((await call(path, { method: 'POST' })).status).toBe(404);

    const tested = await (await call(`/v1/account/channels/${channel.id}/test`, { method: 'POST', token: token() })).json();
    expect(tested.delivery.status).toBe('delivered');
    const alert = emails[1];
    expect(alert.to).toBe('soc@example.org');
    expect(alert.headers?.['List-Unsubscribe-Post']).toBe('List-Unsubscribe=One-Click');

    // One-click unsubscribe, as a mail provider would send it.
    const unsubscribe = new URL(alert.headers!['List-Unsubscribe'].slice(1, -1));
    const res = await call(unsubscribe.pathname + unsubscribe.search, { method: 'POST', body: 'List-Unsubscribe=One-Click', headers: { 'content-type': 'application/x-www-form-urlencoded' } });
    expect(res.status).toBe(200);
    const after = await getChannel(getDb() as any, ADMIN.id, channel.id);
    expect(after).toMatchObject({ enabled: false, disabled_reason: 'Unsubscribed from an email.' });
    expect((await call(unsubscribe.pathname + '?token=forged', { method: 'POST' })).status).toBe(400);
  });

  it("skips confirmation for the Google account's own address", async () => {
    const { channel } = await (await add({ type: 'email', name: 'Me', email: ADMIN.email.toUpperCase() })).json();
    expect(channel).toMatchObject({ enabled: true, confirmed: true });
    expect(emails).toHaveLength(0);
  });

  it('records failed test sends without retrying them', async () => {
    const { channel } = await (await add({ type: 'slack', name: 'Slack', url: SLACK })).json();
    nextResult = () => ({ ok: false, status: 404, error: 'HTTP 404: no_service', retryable: false });
    const { delivery, channel: after } = await (await call(`/v1/account/channels/${channel.id}/test`, { method: 'POST', token: token() })).json();
    expect(delivery).toMatchObject({ status: 'failed', response_status: 404, error: 'HTTP 404: no_service' });
    expect(after).toMatchObject({ last_status: 'failed', consecutive_failures: 0, enabled: true });
    const log = await (await call('/v1/account/channels/deliveries', { token: token() })).json();
    expect(log.deliveries[0]).toMatchObject({ channel_name: 'Slack', status: 'failed' });
  });

  it('retries alerts with backoff, then turns the channel off and tells the owner', async () => {
    const { channel } = await (await add({ type: 'discord', name: 'Discord', url: 'https://discord.com/api/webhooks/1/abc' })).json();
    const db = getDb() as any;
    const row = (await getChannel(db, ADMIN.id, channel.id))!;
    nextResult = () => ({ ok: false, status: 503, error: 'HTTP 503', retryable: true });
    const message = { event: 'alert.cve', title: 'CVE-2024-0001 added to KEV', text: 'Exploited.' };

    for (let i = 0; i < DISABLE_AFTER_FAILURES; i++) {
      const first = await deliver(db, row, message, 'alert', 'https://www.whatcyber.com');
      expect(first).toMatchObject({ status: 'retrying', attempts: 1 });
      for (let attempt = 2; attempt <= MAX_ATTEMPTS; attempt++) {
        await testDb.pg.query(`UPDATE notification_deliveries SET next_attempt_at = now() - interval '1 second' WHERE status = 'retrying'`);
        expect((await processDueRetries(db, 'https://www.whatcyber.com')).attempted).toBe(1);
      }
      const { rows } = await testDb.pg.query<any>('SELECT status, attempts, message FROM notification_deliveries WHERE id = $1', [first.id]);
      expect(rows[0]).toMatchObject({ status: 'failed', attempts: MAX_ATTEMPTS, message: null });
    }
    const after = (await getChannel(db, ADMIN.id, channel.id))!;
    expect(after.enabled).toBe(false);
    expect(after.disabled_reason).toMatch(/Turned off after 3 alerts/);
    expect(emails.map(e => e.to)).toEqual([ADMIN.email]);

    // Turning it back on clears the failure count.
    const reenabled = await (await call(`/v1/account/channels/${channel.id}`, { method: 'PATCH', token: token(), body: { enabled: true } })).json();
    expect(reenabled.channel).toMatchObject({ enabled: true, consecutive_failures: 0, disabled_reason: null });
  });

  it('keeps channels private to their owner and refuses API keys', async () => {
    const { channel } = await (await add({ type: 'slack', name: 'Slack', url: SLACK })).json();
    await testDb.pg.query(`UPDATE notification_channels SET user_id = ${OTHER_USER.id}`);
    expect((await call(`/v1/account/channels/${channel.id}/test`, { method: 'POST', token: token() })).status).toBe(404);
    expect((await call(`/v1/account/channels/${channel.id}`, { method: 'DELETE', token: token() })).status).toBe(404);
    const res = await call('/v1/account/channels', { key: await apiKey() });
    expect(res.status).toBe(403);
    expect((await res.json()).error.code).toBe('session_required');
  });

  it('limits test sends per user', async () => {
    const { channel } = await (await add({ type: 'slack', name: 'Slack', url: SLACK })).json();
    for (let i = 0; i < 10; i++) expect((await call(`/v1/account/channels/${channel.id}/test`, { method: 'POST', token: token() })).status).toBe(200);
    expect((await call(`/v1/account/channels/${channel.id}/test`, { method: 'POST', token: token() })).status).toBe(429);
  });

  it('caps channels per user and deletes them', async () => {
    for (let i = 0; i < 10; i++) expect((await add({ type: 'slack', name: `S${i}`, url: SLACK })).status).toBe(201);
    const over = await add({ type: 'slack', name: 'One too many', url: SLACK });
    expect(over.status).toBe(409);
    expect((await over.json()).error.code).toBe('channel_limit');
    const { channels } = await (await call('/v1/account/channels', { token: token() })).json();
    expect((await call(`/v1/account/channels/${channels[0].id}`, { method: 'DELETE', token: token() })).status).toBe(204);
  });
});
