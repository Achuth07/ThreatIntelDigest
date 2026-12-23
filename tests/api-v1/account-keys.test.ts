import { beforeEach, describe, expect, it } from 'vitest';
import { API_TERMS_VERSION } from '../../server/api-v1/api-keys.js';
import { useTestDb } from '../helpers/db.js';
import { apiKey, call, sessionToken } from '../helpers/request.js';
import { expectContract } from '../helpers/contract.js';
import { ADMIN, OTHER_USER } from '../helpers/seed.js';

const testDb = useTestDb();
const token = () => sessionToken();
// Most tests here are about keys, not the terms: start with the current terms accepted.
beforeEach(async () => { await testDb.pg.query(`UPDATE users SET api_terms_version = $1, api_terms_accepted_at = now()`, [API_TERMS_VERSION]); });

describe('/v1/account/keys', () => {
  it('creates, lists, uses and revokes a key', async () => {
    const created = await call('/v1/account/keys', { method: 'POST', token: token(), body: { name: 'SIEM', scopes: ['catalog:read'], expires_in_days: 30 } });
    expect(created.status).toBe(201);
    const { key, api_key } = await expectContract(created, 'POST', '/account/keys');
    expect(key).toMatch(/^wc_live_[A-Za-z0-9]{16}\.[A-Za-z0-9_-]{43}$/);
    expect(api_key).toMatchObject({ name: 'SIEM', scopes: ['catalog:read'] });
    expect(api_key.expires_at).not.toBeNull();

    const listed = await call('/v1/account/keys', { token: token() });
    const body = await expectContract(listed, 'GET', '/account/keys');
    expect(body.keys.map((k: any) => k.id)).toContain(api_key.id);
    expect(JSON.stringify(body)).not.toContain(key.split('.')[1]);

    expect((await call('/v1/cves', { key })).status).toBe(200);

    const revoked = await call(`/v1/account/keys/${api_key.id}`, { method: 'DELETE', token: token() });
    expect(revoked.status).toBe(204);
    await expectContract(revoked, 'DELETE', '/account/keys/{id}');
    expect((await call('/v1/cves', { key })).status).toBe(401);
    expect((await call(`/v1/account/keys/${api_key.id}`, { method: 'DELETE', token: token() })).status).toBe(404);
  });

  it('gives a new key every read scope by default', async () => {
    const res = await call('/v1/account/keys', { method: 'POST', token: token(), body: { name: 'Default scopes' } });
    const { api_key } = await expectContract(res, 'POST', '/account/keys');
    expect(api_key.scopes).toEqual(['catalog:read', 'kev:read', 'actors:read', 'news:read', 'stats:read']);
  });

  it('refuses an API key: keys cannot manage keys', async () => {
    const res = await call('/v1/account/keys', { key: await apiKey() });
    expect(res.status).toBe(403);
    expect((await expectContract(res, 'GET', '/account/keys')).error.code).toBe('session_required');
  });

  it.each([
    [{ name: '' }, 'name'],
    [{ name: 'x', scopes: ['admin:write'] }, 'scopes.0'],
    [{ name: 'x', expires_in_days: 0 }, 'expires_in_days'],
  ])('rejects the body %j', async (body, field) => {
    const res = await call('/v1/account/keys', { method: 'POST', token: token(), body });
    expect(res.status).toBe(400);
    const parsed = await expectContract(res, 'POST', '/account/keys');
    expect(parsed.error.details.fields.map((f: any) => f.field)).toContain(field);
  });

  it('returns validation_error for malformed JSON', async () => {
    const res = await call('/v1/account/keys', { method: 'POST', token: token(), body: '{"name":' });
    expect(res.status).toBe(400);
    expect((await res.json()).error.code).toBe('validation_error');
  });

  it('stops at five active keys', async () => {
    await testDb.pg.exec('DELETE FROM api_keys');
    for (let i = 0; i < 5; i++) {
      expect((await call('/v1/account/keys', { method: 'POST', token: token(), body: { name: `k${i}` } })).status).toBe(201);
    }
    const res = await call('/v1/account/keys', { method: 'POST', token: token(), body: { name: 'one too many' } });
    expect(res.status).toBe(409);
    expect((await expectContract(res, 'POST', '/account/keys')).error.code).toBe('key_limit');
  });

  it('returns 404 for a key id that is not a uuid', async () => {
    const res = await call('/v1/account/keys/123', { method: 'DELETE', token: token() });
    expect(res.status).toBe(404);
  });

  it('lists can_create_keys as true for a Google sign-in account', async () => {
    const body = await expectContract(await call('/v1/account/keys', { token: token() }), 'GET', '/account/keys');
    expect(body).toMatchObject({ can_create_keys: true, create_blocked_reason: null });
  });

  it('refuses keys for an account without Google sign-in (WHA-44)', async () => {
    await testDb.pg.exec(`UPDATE users SET google_id = NULL, password_hash = 'x', email_verified = true WHERE id = 1`);
    try {
      const listed = await expectContract(await call('/v1/account/keys', { token: token() }), 'GET', '/account/keys');
      expect(listed.can_create_keys).toBe(false);
      expect(listed.create_blocked_reason).toMatch(/Google/);
      // email_verified is not trusted: it was set without sending anything.
      const res = await call('/v1/account/keys', { method: 'POST', token: token(), body: { name: 'blocked' } });
      expect(res.status).toBe(403);
      expect((await expectContract(res, 'POST', '/account/keys')).error.code).toBe('verification_required');
    } finally {
      await testDb.pg.exec(`UPDATE users SET google_id = 'google-test-admin', password_hash = NULL WHERE id = 1`);
    }
  });

  it('renames a key (PATCH) and leaves its secret working', async () => {
    await testDb.pg.exec('DELETE FROM api_keys');
    const created = await expectContract(await call('/v1/account/keys', { method: 'POST', token: token(), body: { name: 'old name' } }), 'POST', '/account/keys');
    const res = await call(`/v1/account/keys/${created.api_key.id}`, { method: 'PATCH', token: token(), body: { name: '  New name ' } });
    expect(res.status).toBe(200);
    expect((await expectContract(res, 'PATCH', '/account/keys/{id}')).name).toBe('New name');
    expect((await call('/v1/cves', { key: created.key })).status).toBe(200);
    const bad = await call(`/v1/account/keys/${created.api_key.id}`, { method: 'PATCH', token: token(), body: { name: '' } });
    expect(bad.status).toBe(400);
    await expectContract(bad, 'PATCH', '/account/keys/{id}');
    expect((await call('/v1/account/keys/not-a-uuid', { method: 'PATCH', token: token(), body: { name: 'x' } })).status).toBe(404);
  });

  it("returns 404 for another user's key on rename and revoke (WHA-46)", async () => {
    // A key that belongs to someone else. Only the admin can call these routes today, so the
    // admin's session stands in for any signed-in user.
    await testDb.pg.exec('DELETE FROM api_keys');
    const { createKey } = await import('../../server/api-v1/api-keys.js');
    const { summary } = await createKey(testDb.db as any, OTHER_USER.id, { name: 'not yours' });
    const rename = await call(`/v1/account/keys/${summary.id}`, { method: 'PATCH', token: token(), body: { name: 'mine now' } });
    expect(rename.status).toBe(404);
    const revoke = await call(`/v1/account/keys/${summary.id}`, { method: 'DELETE', token: token() });
    expect(revoke.status).toBe(404);
    const listed = await expectContract(await call('/v1/account/keys', { token: token() }), 'GET', '/account/keys');
    expect(listed.keys.map((k: any) => k.id)).not.toContain(summary.id);
    const { rows } = await testDb.pg.query<{ name: string; revoked: boolean }>(`SELECT name, revoked_at IS NOT NULL AS revoked FROM api_keys WHERE id = $1`, [summary.id]);
    expect(rows[0]).toEqual({ name: 'not yours', revoked: false });
  });
});

describe('API terms (WHA-73)', () => {
  beforeEach(async () => { await testDb.pg.query(`UPDATE users SET api_terms_version = NULL, api_terms_accepted_at = NULL`); });
  const create = (body: Record<string, unknown>) => call('/v1/account/keys', { method: 'POST', token: token(), body: { name: 'Terms test', ...body } });
  const accepted = async () => (await testDb.pg.query<any>(`SELECT api_terms_version, api_terms_accepted_at FROM users WHERE id = ${ADMIN.id}`)).rows[0];

  it('refuses a first key until the terms are accepted', async () => {
    const res = await create({});
    expect(res.status).toBe(400);
    expect((await res.json()).error.code).toBe('terms_required');
    expect((await testDb.pg.query<any>('SELECT count(*)::int AS n FROM api_keys WHERE name = $1', ['Terms test'])).rows[0].n).toBe(0);
    expect((await create({ accept_terms: false })).status).toBe(400);
  });

  it('records the acceptance once, with the key that accepted it', async () => {
    const list = async () => (await call('/v1/account/keys', { token: token() })).json();
    expect(await list()).toMatchObject({ terms_accepted: false, terms_version: API_TERMS_VERSION, terms_url: 'https://www.whatcyber.com/docs/terms' });
    expect((await create({ accept_terms: true })).status).toBe(201);
    expect((await accepted()).api_terms_version).toBe(API_TERMS_VERSION);
    expect((await list()).terms_accepted).toBe(true);
    expect((await create({ name: 'Second key' })).status).toBe(201);
  });

  it('asks again when the terms change', async () => {
    await testDb.pg.query(`UPDATE users SET api_terms_version = '2020-01-01', api_terms_accepted_at = now()`);
    expect((await create({})).status).toBe(400);
  });
});

