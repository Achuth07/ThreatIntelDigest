import { beforeEach, describe, expect, it } from 'vitest';
import { useTestDb } from '../helpers/db.js';
import { apiKey, call, sessionToken } from '../helpers/request.js';
import { expectContract } from '../helpers/contract.js';
import { ADMIN, OTHER_USER } from '../helpers/seed.js';
import { pruneOldUsage, routeGroup, statusGroup, setUserSuspended } from '../../server/api-v1/usage.js';
import { getDb } from '../../server/db.js';

const testDb = useTestDb();
// Each test makes its own keys; start from none so the 5-key limit never gets in the way.
beforeEach(async () => { await testDb.pg.exec('DELETE FROM api_keys; DELETE FROM api_user_suspensions'); });
const token = () => sessionToken();
const keyIdOf = (key: string) => key.slice('wc_live_'.length).split('.')[0];

async function rows() {
  const { rows } = await testDb.pg.query<any>('SELECT key_id, user_id, route_group, status_group, requests FROM api_usage_daily ORDER BY route_group, status_group');
  return rows;
}

describe('usage recording (WHA-47)', () => {
  it('groups paths and statuses from fixed lists', () => {
    expect(routeGroup('/v1/cves/CVE-2021-44228')).toBe('cves');
    expect(routeGroup('/api/v1/threat-actors/x/cves')).toBe('threat-actors');
    expect(routeGroup('/v1/../../etc/passwd')).toBe('other');
    expect(routeGroup('/v1/secret-token-in-path')).toBe('other');
    expect([200, 304, 404, 429, 503].map(statusGroup)).toEqual(['2xx', '3xx', '4xx', '429', '5xx']);
  });

  it('counts a known load exactly, per key, route group and status group', async () => {
    const key = await apiKey(['catalog:read', 'kev:read']);
    const other = await apiKey(['catalog:read']);
    for (let i = 0; i < 20; i++) expect((await call('/v1/cves?page_size=1', { key })).status).toBe(200);
    for (let i = 0; i < 7; i++) expect((await call('/v1/kev?page_size=1', { key })).status).toBe(200);
    for (let i = 0; i < 3; i++) expect((await call('/v1/cves/CVE-1999-0000', { key })).status).toBe(404);
    for (let i = 0; i < 2; i++) expect((await call('/v1/cves?page_size=1', { key: other })).status).toBe(200);
    // Bad keys are not attributable, and session requests are not counted.
    expect((await call('/v1/cves', { key: 'wc_live_nope.nope' })).status).toBe(401);
    expect((await call('/v1/ping', { token: token() })).status).toBe(200);

    expect(await rows()).toEqual([
      { key_id: keyIdOf(key), user_id: ADMIN.id, route_group: 'cves', status_group: '2xx', requests: 20 },
      { key_id: keyIdOf(other), user_id: ADMIN.id, route_group: 'cves', status_group: '2xx', requests: 2 },
      { key_id: keyIdOf(key), user_id: ADMIN.id, route_group: 'cves', status_group: '4xx', requests: 3 },
      { key_id: keyIdOf(key), user_id: ADMIN.id, route_group: 'kev', status_group: '2xx', requests: 7 },
    ].sort((a, b) => a.route_group.localeCompare(b.route_group) || a.status_group.localeCompare(b.status_group) || 0));
  });

  it('counts requests refused by the account rate limit as 429', async () => {
    const key = await apiKey();
    const minute = Math.floor(Date.now() / 60_000) * 60;
    await testDb.pg.query(`INSERT INTO api_rate_limits (bucket, window_start, hits) VALUES ($1, to_timestamp($2), 60)`, [`admin-minute:admin:${ADMIN.id}`, minute]);
    expect((await call('/v1/cves', { key })).status).toBe(429);
    expect(await rows()).toEqual([{ key_id: keyIdOf(key), user_id: ADMIN.id, route_group: 'cves', status_group: '429', requests: 1 }]);
  });

  it('stores no paths, query strings or bodies', async () => {
    const key = await apiKey();
    await call('/v1/cves?search=someone%40example.com', { key });
    const dump = JSON.stringify(await rows());
    expect(dump).not.toContain('example.com');
    expect(dump).not.toContain('search');
  });

  it('deletes days older than 13 months', async () => {
    await testDb.pg.query(`INSERT INTO api_usage_daily (day, key_id, user_id, route_group, status_group, requests) VALUES
      (current_date - interval '14 months', 'old', $1, 'cves', '2xx', 5),
      (current_date - interval '12 months', 'kept', $1, 'cves', '2xx', 5)`, [ADMIN.id]);
    await pruneOldUsage(getDb() as any);
    expect((await rows()).map(r => r.key_id)).toEqual(['kept']);
  });
});

describe('GET /v1/account/api-usage', () => {
  it('reports days, keys, route groups and quota', async () => {
    const key = await apiKey(['catalog:read', 'kev:read']);
    for (let i = 0; i < 3; i++) await call('/v1/cves?page_size=1', { key });
    await call('/v1/kev?page_size=1', { key });
    await call('/v1/cves/CVE-1999-0000', { key });

    const res = await call('/v1/account/api-usage?days=7', { token: token() });
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    const body = await expectContract(res, 'GET', '/account/api-usage');
    expect(body.days).toHaveLength(7);
    expect(body.days.at(-1)).toMatchObject({ date: new Date().toISOString().slice(0, 10), requests: 5, errors: 1, rate_limited: 0 });
    expect(body.days.slice(0, -1).every((d: any) => d.requests === 0)).toBe(true);
    expect(body.totals).toEqual({ requests: 5, errors: 1, rate_limited: 0 });
    expect(body.keys).toEqual([{ key_id: keyIdOf(key), name: 'test', requests: 5, errors: 1, rate_limited: 0 }]);
    expect(body.routes).toEqual([{ route_group: 'cves', requests: 4 }, { route_group: 'kev', requests: 1 }]);
    // The quota counts every request, including this session one.
    const day = body.quota.find((q: any) => q.name === 'day');
    expect(day).toMatchObject({ limit: 1000, used: 6, remaining: 994 });
  });

  it('only shows the caller\'s own usage', async () => {
    await testDb.pg.query(`INSERT INTO api_usage_daily (day, key_id, user_id, route_group, status_group, requests) VALUES (current_date, 'someone', $1, 'cves', '2xx', 9)`, [OTHER_USER.id]);
    const body = await (await call('/v1/account/api-usage', { token: token() })).json();
    expect(body.totals.requests).toBe(0);
    expect(body.days).toHaveLength(30);
  });

  it('refuses API keys and bad days', async () => {
    const res = await call('/v1/account/api-usage', { key: await apiKey() });
    expect(res.status).toBe(403);
    expect((await expectContract(res, 'GET', '/account/api-usage')).error.code).toBe('session_required');
    const bad = await call('/v1/account/api-usage?days=91', { token: token() });
    expect(bad.status).toBe(400);
    await expectContract(bad, 'GET', '/account/api-usage');
  });
});

describe('admin controls', () => {
  it('reports totals, error rate and top keys', async () => {
    const key = await apiKey();
    for (let i = 0; i < 3; i++) await call('/v1/cves?page_size=1', { key });
    await call('/v1/cves/CVE-1999-0000', { key });
    const res = await call('/v1/admin/api-usage?days=7', { token: token() });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.totals).toMatchObject({ requests: 4, errors: 1, rate_limited: 0, error_rate: 0.25, active_keys: 1 });
    expect(body.top_keys[0]).toMatchObject({ key_id: keyIdOf(key), email: ADMIN.email, requests: 4, status: 'active', user_suspended: false });
  });

  it('suspends a key, refuses it, and lifts the suspension', async () => {
    const key = await apiKey();
    const id = keyIdOf(key);
    expect((await call(`/v1/admin/keys/${id}/suspension`, { method: 'POST', token: token() })).status).toBe(204);
    expect((await call(`/v1/admin/keys/${id}/suspension`, { method: 'POST', token: token() })).status).toBe(404);
    expect((await call('/v1/cves', { key })).status).toBe(401);
    const listed = await (await call('/v1/account/keys', { token: token() })).json();
    expect(listed.keys.find((k: any) => k.key_id === id).suspended_at).not.toBeNull();

    expect((await call(`/v1/admin/keys/${id}/suspension`, { method: 'DELETE', token: token() })).status).toBe(204);
    expect((await call('/v1/cves', { key })).status).toBe(200);
  });

  it('revokes a key', async () => {
    const key = await apiKey();
    expect((await call(`/v1/admin/keys/${keyIdOf(key)}`, { method: 'DELETE', token: token() })).status).toBe(204);
    expect((await call('/v1/cves', { key })).status).toBe(401);
    expect((await call(`/v1/admin/keys/${keyIdOf(key)}`, { method: 'DELETE', token: token() })).status).toBe(404);
  });

  it('suspends a user\'s API access, which stops all their keys', async () => {
    const key = await apiKey();
    await setUserSuspended(getDb() as any, ADMIN.id, true, 'test');
    expect((await call('/v1/cves', { key })).status).toBe(401);
    await setUserSuspended(getDb() as any, ADMIN.id, false);
    expect((await call('/v1/cves', { key })).status).toBe(200);

    expect((await call(`/v1/admin/users/${OTHER_USER.id}/api-suspension`, { method: 'POST', token: token(), body: { reason: 'abuse' } })).status).toBe(204);
    const usage = await (await call('/v1/admin/api-usage', { token: token() })).json();
    expect(usage.suspended_users).toEqual([expect.objectContaining({ user_id: OTHER_USER.id, email: OTHER_USER.email, reason: 'abuse' })]);
    expect((await call(`/v1/admin/users/${OTHER_USER.id}/api-suspension`, { method: 'DELETE', token: token() })).status).toBe(204);
    expect((await call(`/v1/admin/users/${ADMIN.id}/api-suspension`, { method: 'POST', token: token() })).status).toBe(400);
  });

  it('refuses API keys and non-admins', async () => {
    const key = await apiKey();
    expect((await call('/v1/admin/api-usage', { key })).status).toBe(403);
    expect((await call(`/v1/admin/keys/${keyIdOf(key)}/suspension`, { method: 'POST', key })).status).toBe(403);
    const member = sessionToken({ userId: OTHER_USER.id, email: OTHER_USER.email, isAdmin: false });
    expect((await call('/v1/admin/api-usage', { token: member })).status).toBe(403);
    expect((await call('/v1/admin/api-usage')).status).toBe(401);
  });

  it('keeps admin routes out of the public spec', async () => {
    const spec = await (await call('/v1/openapi.json')).json();
    expect(Object.keys(spec.paths).filter(p => p.startsWith('/admin'))).toEqual([]);
    expect(spec.paths['/account/api-usage']).toBeDefined();
  });
});
