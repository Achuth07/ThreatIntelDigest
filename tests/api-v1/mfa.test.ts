import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import bcrypt from 'bcrypt';
import { API_TERMS_VERSION } from '../../server/api-v1/api-keys.js';
import { verifySessionToken } from '../../server/api-v1/auth.js';
import { codeForStep, stepAt } from '../../server/auth/totp.js';
import { completeChallenge, newChallenge } from '../../server/auth/mfa.js';
import { useTestDb } from '../helpers/db.js';
import { call, sessionToken } from '../helpers/request.js';
import { ADMIN, OTHER_USER } from '../helpers/seed.js';

// Two-step sign-in (WHA-86), through the site's API handler, as a browser uses it. The handler opens
// its own Neon connection for sign-in, so that is replaced with the test database here.
const holder = vi.hoisted(() => ({ db: null as any }));
vi.mock('drizzle-orm/neon-serverless', () => ({ drizzle: () => holder.db }));
vi.mock('../../server/email-service.js', () => ({ sendVerificationEmail: vi.fn(), sendPasswordResetEmail: vi.fn() }));

const testDb = useTestDb();
const PASSWORD = 'Correct-horse-7';
let passwordHash: string;
let handler: (req: any, res: any) => Promise<unknown>;

beforeAll(async () => {
  holder.db = testDb.db;
  process.env.DATABASE_URL = 'postgres://user:pass@localhost.invalid/test';
  passwordHash = await bcrypt.hash(PASSWORD, 4);
  handler = (await import('../../api/index.js')).default as any;
});
beforeEach(async () => {
  await testDb.pg.query('UPDATE users SET password_hash = $1, google_id = NULL WHERE id = $2', [passwordHash, OTHER_USER.id]);
  await testDb.pg.query('UPDATE users SET password_hash = $1, api_terms_version = $2 WHERE id = $3', [passwordHash, API_TERMS_VERSION, ADMIN.id]);
  await testDb.pg.exec('DELETE FROM api_keys');
});

async function site(method: string, url: string, body?: unknown, token?: string) {
  const result = { status: 200, body: null as any, headers: {} as Record<string, string> };
  const res: any = {
    status: (code: number) => { result.status = code; return res; },
    json: (data: any) => { result.body = data; return res; },
    send: (data: any) => { result.body = data; return res; },
    setHeader: (name: string, value: string) => { result.headers[name.toLowerCase()] = value; return res; },
    end: () => res,
  };
  await handler({ method, url, query: {}, body, headers: { host: 'localhost', 'x-real-ip': '198.51.100.7', ...(token ? { authorization: `Bearer ${token}` } : {}) } }, res);
  return result;
}

const user = () => sessionToken({ userId: OTHER_USER.id, email: OTHER_USER.email, isAdmin: false });
const login = (email = OTHER_USER.email, password = PASSWORD) => site('POST', '/api/auth/email/login', { email, password });
const secondStep = (challenge: string, code: string) => site('POST', '/api/auth/email/login/mfa', { challenge, code });
const mfa = (action: string, body: unknown, token = user()) => site('POST', `/api/account/mfa/${action}`, body, token);
// Codes work once, so each use in a test takes a later one: -1, 0 and 1 are all accepted now.
const codeAt = (secret: string, offset: number) => codeForStep(secret, stepAt() + offset);

async function enrol(token = user()) {
  const { body: { secret } } = await mfa('setup', { password: PASSWORD }, token);
  const enabled = await mfa('enable', { code: codeAt(secret, -1) }, token);
  expect(enabled.status).toBe(200);
  return { secret: secret as string, codes: enabled.body.recoveryCodes as string[] };
}

describe('turning two-step sign-in on', () => {
  it('needs the password, then a code, and gives ten recovery codes', async () => {
    expect((await mfa('setup', {})).status).toBe(400);
    expect((await mfa('setup', { password: 'wrong' })).body.code).toBe('password_wrong');
    const setup = await mfa('setup', { password: PASSWORD });
    expect(setup.status).toBe(200);
    expect(setup.headers['cache-control']).toBe('no-store');
    expect(setup.body.uri).toContain(setup.body.secret);

    // An unfinished setup changes nothing at sign-in.
    expect((await login()).body.token).toBeTruthy();
    expect((await site('GET', '/api/account/mfa', undefined, user())).body).toEqual({ hasPassword: true, google: false, enabled: false, recoveryCodesLeft: 0 });

    expect((await mfa('enable', { code: '000000' })).status).toBe(403);
    const enabled = await mfa('enable', { code: codeAt(setup.body.secret, 0) });
    expect(new Set(enabled.body.recoveryCodes).size).toBe(10);
    for (const code of enabled.body.recoveryCodes) expect(code).toMatch(/^[a-hjkmnp-z2-9]{5}-[a-hjkmnp-z2-9]{5}$/);
    expect((await site('GET', '/api/account/mfa', undefined, user())).body).toMatchObject({ enabled: true, recoveryCodesLeft: 10 });
    expect((await mfa('setup', { password: PASSWORD })).body.code).toBe('mfa_enabled');
  });

  it('stores the secret encrypted and the recovery codes hashed', async () => {
    const { secret, codes } = await enrol();
    const stored = JSON.stringify((await testDb.pg.query('SELECT * FROM user_mfa')).rows);
    expect(stored).not.toContain(secret);
    for (const code of codes) {
      expect(stored).not.toContain(code);
      expect(stored).not.toContain(code.replace('-', ''));
    }
  });

  it('is not offered to an account that only signs in with Google', async () => {
    await testDb.pg.query(`UPDATE users SET password_hash = NULL, google_id = 'g-2' WHERE id = $1`, [OTHER_USER.id]);
    expect((await site('GET', '/api/account/mfa', undefined, user())).body).toMatchObject({ hasPassword: false, google: true, enabled: false });
    expect((await mfa('setup', { password: 'x' })).body.code).toBe('google_only');
  });

  it('needs a signed-in user', async () => {
    expect((await site('GET', '/api/account/mfa')).status).toBe(401);
    for (const action of ['setup', 'enable', 'disable', 'recovery-codes']) expect((await site('POST', `/api/account/mfa/${action}`, {})).status).toBe(401);
  });
});

describe('signing in', () => {
  it('is unchanged without two-step sign-in', async () => {
    const res = await login();
    expect(res.body.user).toMatchObject({ id: OTHER_USER.id, email: OTHER_USER.email, isAdmin: false });
    expect(verifySessionToken(res.body.token, process.env.SESSION_SECRET!)).toMatchObject({ userId: OTHER_USER.id });
  });

  it('asks for a code, and gives a login token only for a good one', async () => {
    const { secret } = await enrol();
    expect((await login(OTHER_USER.email, 'wrong')).body).toEqual({ message: 'Email or password is wrong' });
    const first = await login();
    expect(Object.keys(first.body).sort()).toEqual(['challenge', 'mfaRequired']);
    // The challenge is not a login token anywhere.
    expect((await site('GET', '/api/account/mfa', undefined, first.body.challenge)).status).toBe(401);
    expect((await call('/v1/account/keys', { token: first.body.challenge })).status).toBe(401);

    expect((await secondStep(first.body.challenge, '')).body.code).toBe('mfa_required');
    expect((await secondStep(first.body.challenge, 'nonsense')).body.code).toBe('mfa_invalid');
    const code = codeAt(secret, 0);
    const second = await secondStep(first.body.challenge, code);
    expect(second.body.user).toMatchObject({ id: OTHER_USER.id });
    expect(verifySessionToken(second.body.token, process.env.SESSION_SECRET!)).toMatchObject({ userId: OTHER_USER.id });

    // The same code again, or an earlier one, is refused.
    expect((await secondStep(first.body.challenge, code)).body.code).toBe('mfa_reused');
    expect((await secondStep(first.body.challenge, codeAt(secret, -1))).body.code).toBe('mfa_reused');
  });

  it('lets only one of two requests with the same code in', async () => {
    const { secret, codes } = await enrol();
    const { body: { challenge } } = await login();
    for (const code of [codeAt(secret, 0), codes[0]]) {
      const results = await Promise.all([secondStep(challenge, code), secondStep(challenge, code)]);
      expect(results.filter(r => r.body.token)).toHaveLength(1);
    }
  });

  it('takes a recovery code once, however it is typed', async () => {
    const { codes } = await enrol();
    const { body: { challenge } } = await login();
    expect((await secondStep(challenge, ` ${codes[0].toUpperCase().replace('-', ' ')} `)).body.token).toBeTruthy();
    expect((await secondStep(challenge, codes[0])).body.code).toBe('mfa_invalid');
    expect((await site('GET', '/api/account/mfa', undefined, user())).body.recoveryCodesLeft).toBe(9);
  });

  it('refuses a challenge that is old, altered, for someone else or from before a password change', async () => {
    const { secret } = await enrol();
    const code = codeAt(secret, 0);
    const db = testDb.db as any;
    const good = newChallenge(OTHER_USER.id, passwordHash);
    const [id, expiry, mac] = good.split('.');
    const bad = [undefined, '', 'x', `${ADMIN.id}.${expiry}.${mac}`, `${id}.${Number(expiry) + 60}.${mac}`, `99999999999.${expiry}.${mac}`, newChallenge(OTHER_USER.id, 'old-hash')];
    for (const challenge of bad) await expect(completeChallenge(db, challenge, code)).rejects.toMatchObject({ status: 401, code: 'challenge_expired' });
    await expect(completeChallenge(db, good, code, Date.now() + 301_000)).rejects.toMatchObject({ code: 'challenge_expired' });
    // None of those used the code up.
    expect(await completeChallenge(db, good, code)).toBe(OTHER_USER.id);
  });

  it('stops after ten attempts, even with the right code', async () => {
    const { secret } = await enrol(); // one attempt
    const { body: { challenge } } = await login();
    for (let i = 0; i < 9; i++) expect((await secondStep(challenge, 'aaaaaaaaaa')).status).toBe(403);
    const blocked = await secondStep(challenge, codeAt(secret, 0));
    expect(blocked.status).toBe(429);
    expect(blocked.body.message).toMatch(/Try again in/);
    expect((await mfa('disable', { code: codeAt(secret, 0) })).status).toBe(429);
  });

  it('limits password guesses at setup', async () => {
    for (let i = 0; i < 10; i++) expect((await mfa('setup', { password: 'wrong' })).status).toBe(403);
    expect((await mfa('setup', { password: PASSWORD })).status).toBe(429);
  });
});

describe('changing it', () => {
  it('turns off only with a fresh code, and then the password is enough', async () => {
    const { secret } = await enrol();
    expect((await mfa('disable', {})).body.code).toBe('mfa_required');
    expect((await mfa('disable', { code: codeAt(secret, -1) })).body.code).toBe('mfa_reused');
    expect((await mfa('disable', { code: codeAt(secret, 0) })).body).toMatchObject({ enabled: false, recoveryCodesLeft: 0 });
    expect((await login()).body.token).toBeTruthy();
    expect((await mfa('disable', { code: codeAt(secret, 1) })).body.code).toBe('mfa_off');
  });

  it('can be turned off with a recovery code, for a lost phone', async () => {
    const { codes } = await enrol();
    expect((await mfa('disable', { code: codes[3] })).status).toBe(200);
  });

  it('replaces recovery codes, and the old ones stop working', async () => {
    const { secret, codes } = await enrol();
    const replaced = await mfa('recovery-codes', { code: codeAt(secret, 0) });
    expect(replaced.body.recoveryCodes).toHaveLength(10);
    const { body: { challenge } } = await login();
    expect((await secondStep(challenge, codes[1])).body.code).toBe('mfa_invalid');
    expect((await secondStep(challenge, replaced.body.recoveryCodes[1])).body.token).toBeTruthy();
  });
});

describe('creating an API key', () => {
  const create = (body: object = {}) => call('/v1/account/keys', { method: 'POST', token: sessionToken(), body: { name: 'SIEM', ...body } });

  it('needs a fresh code once two-step sign-in is on', async () => {
    expect((await (await call('/v1/account/keys', { token: sessionToken() })).json()).mfa_code_required).toBe(false);
    expect((await create()).status).toBe(201);

    const { secret } = await enrol(sessionToken());
    expect((await (await call('/v1/account/keys', { token: sessionToken() })).json()).mfa_code_required).toBe(true);
    const missing = await create();
    expect([missing.status, (await missing.json()).error.code]).toEqual([403, 'mfa_required']);
    expect((await (await create({ mfa_code: 'aaaaaaaaaa' })).json()).error.code).toBe('mfa_invalid');
    const code = codeAt(secret, 0);
    expect((await create({ mfa_code: code })).status).toBe(201);
    expect((await (await create({ mfa_code: code })).json()).error.code).toBe('mfa_reused');
    expect((await testDb.pg.query('SELECT count(*)::int AS n FROM api_keys')).rows).toEqual([{ n: 2 }]);
  });
});

describe('signing up', () => {
  it('refuses a weak password', async () => {
    const res = await site('POST', '/api/auth/email/register', { name: 'Test', email: 'weak@test.local', password: 'password' });
    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/uppercase/);
  });
});
