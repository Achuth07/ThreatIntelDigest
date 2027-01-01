import { beforeEach, describe, expect, it } from 'vitest';
import { useTestDb } from '../helpers/db.js';
import { apiKey, call, sessionToken } from '../helpers/request.js';
import { expectContract } from '../helpers/contract.js';
import { ADMIN } from '../helpers/seed.js';
import { resetStatusCache } from '../../server/api-v1/routes/meta.js';
import { DATASETS, assess, recordDatasetFailure, recordDatasetSync } from '../../server/services/dataset-status.js';
import { getDb } from '../../server/db.js';

const testDb = useTestDb();
beforeEach(async () => {
  await testDb.pg.exec('DELETE FROM api_keys');
  resetStatusCache();
});
const keyIdOf = (key: string) => key.slice('wc_live_'.length).split('.')[0];

describe('GET /v1/me', () => {
  it('describes the key, the plan, the limits and today\'s usage for this key only', async () => {
    const key = await apiKey(['catalog:read', 'kev:read']);
    const other = await apiKey(['catalog:read']);
    await call('/v1/cves?page_size=1', { key });
    await call('/v1/cves/CVE-1999-0000', { key });
    await call('/v1/cves?page_size=1', { key: other });

    const res = await call('/v1/me', { key });
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    const body = await expectContract(res, 'GET', '/me');
    expect(body.key).toMatchObject({ key_id: keyIdOf(key), name: 'test', scopes: ['catalog:read', 'kev:read'], expires_at: null });
    expect(body.plan).toEqual({ id: 'beta', name: 'Private beta' });
    expect(body.limits.map((l: any) => l.name)).toEqual(['minute', 'day']);
    // Limits are per account: all four requests so far, this one included.
    expect(body.limits.find((l: any) => l.name === 'day')).toMatchObject({ limit: 1000, used: 4, remaining: 996 });
    // Usage is this key's, before this request.
    expect(body.usage_today).toMatchObject({ date: new Date().toISOString().slice(0, 10), requests: 2, errors: 1, rate_limited: 0 });
    const text = JSON.stringify(body);
    expect(text).not.toContain(ADMIN.email);
    expect(text).not.toContain(keyIdOf(other));
    expect(text).not.toContain(key.split('.')[1]);
  });

  it('works for a key with any scope', async () => {
    const res = await call('/v1/me', { key: await apiKey(['news:read']) });
    expect(res.status).toBe(200);
  });

  it('refuses a session token, and requests without a key', async () => {
    const res = await call('/v1/me', { token: sessionToken() });
    expect(res.status).toBe(403);
    expect((await expectContract(res, 'GET', '/me')).error.code).toBe('key_required');
    expect((await call('/v1/me')).status).toBe(401);
  });
});

describe('GET /v1/status', () => {
  it('needs no key, lists every dataset, and is cached for 15 minutes', async () => {
    await recordDatasetSync(getDb() as any, 'cves');
    await recordDatasetSync(getDb() as any, 'kev', { sourceUpdatedAt: '2026-12-12T17:00:00Z' });
    const res = await call('/v1/status');
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('public, max-age=60, s-maxage=900');
    expect(res.headers.get('ratelimit-limit')).toBe('30');
    const body = await expectContract(res, 'GET', '/status');
    expect(body.api_version).toBe('v1');
    expect(body.datasets.map((d: any) => d.id)).toEqual(DATASETS.map(d => d.id));
    const cves = body.datasets.find((d: any) => d.id === 'cves');
    expect(cves).toMatchObject({ status: 'ok', message: null, stale_after_hours: 30 });
    expect(cves.record_count).toBeGreaterThan(0);
    expect(body.datasets.find((d: any) => d.id === 'kev')).toMatchObject({ status: 'ok', source_updated_at: '2026-12-12T17:00:00.000Z' });
    // Nothing recorded yet: unknown, which does not make the whole API degraded.
    expect(body.datasets.find((d: any) => d.id === 'epss')).toMatchObject({ status: 'unknown', last_synced_at: null });
    // News freshness comes from the newest article.
    expect(body.datasets.find((d: any) => d.id === 'news').last_synced_at).not.toBeNull();

    // While cached, a change in the table does not show yet.
    await recordDatasetFailure(getDb() as any, 'cves', new Error('NVD returned 503'));
    const again = await (await call('/v1/status')).json();
    expect(again.datasets.find((d: any) => d.id === 'cves').status).toBe('ok');
  });

  it('shows a stale dataset as degraded, and the whole API as degraded', async () => {
    await recordDatasetSync(getDb() as any, 'epss', { now: new Date(Date.now() - 40 * 3_600_000) });
    const body = await (await call('/v1/status')).json();
    expect(body.status).toBe('degraded');
    expect(body.datasets.find((d: any) => d.id === 'epss')).toMatchObject({ status: 'degraded', message: 'No successful sync in the last 36 hours.' });
  });

  it('shows a failed latest run as degraded without leaking the error text', async () => {
    await recordDatasetSync(getDb() as any, 'kev');
    await recordDatasetFailure(getDb() as any, 'kev', new Error('connect ECONNREFUSED 10.0.0.5:5432'), new Date(Date.now() + 1000)); // later than the sync, even on a fast machine
    const body = await (await call('/v1/status')).json();
    const kev = body.datasets.find((d: any) => d.id === 'kev');
    expect(kev.status).toBe('degraded');
    expect(kev.last_synced_at).not.toBeNull();
    expect(JSON.stringify(body)).not.toContain('ECONNREFUSED');
  });

  it('is still limited per IP', async () => {
    for (let i = 0; i < 30; i++) await call('/v1/status', { ip: '203.0.113.77' });
    expect((await call('/v1/status', { ip: '203.0.113.77' })).status).toBe(429);
  });
});

describe('dataset freshness rules', () => {
  const cves = DATASETS.find(d => d.id === 'cves')!;
  const cwes = DATASETS.find(d => d.id === 'cwes')!;
  const now = Date.parse('2026-12-14T12:00:00Z');
  it.each([
    ['ok inside the window', { last_synced_at: '2026-12-13T15:00:00Z' }, 'ok'],
    ['degraded past the window', { last_synced_at: '2026-12-13T05:59:00Z' }, 'degraded'],
    ['degraded when the latest run failed', { last_synced_at: '2026-12-14T11:00:00Z', last_attempt_at: '2026-12-14T11:30:00Z', last_error: 'x' }, 'degraded'],
    ['ok when a failure was followed by a success', { last_synced_at: '2026-12-14T11:30:00Z', last_attempt_at: '2026-12-14T11:30:00Z', last_error: null }, 'ok'],
    ['unknown with no record', undefined, 'unknown'],
    ['degraded when only failures exist', { last_attempt_at: '2026-12-14T11:00:00Z', last_error: 'x' }, 'degraded'],
  ])('%s', (_label, row, expected) => {
    expect(assess(cves, row as any, now).status).toBe(expected);
  });
  it('never marks the CWE catalogue stale', () => {
    expect(assess(cwes, { last_synced_at: '2025-01-01T00:00:00Z' }, now).status).toBe('ok');
  });
});
