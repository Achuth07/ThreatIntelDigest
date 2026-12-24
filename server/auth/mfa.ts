import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { sql, type SQL } from 'drizzle-orm';
import { hit, type Limit } from '../api-v1/rate-limit.js';
import { MissingKeyError, decryptMfaSecret, encryptMfaSecret, hashRecoveryCode } from '../notifications/crypto.js';
import { verifyPassword } from './password-utils.js';
import { matchingStep, newTotpSecret, otpauthUri } from './totp.js';

// Multi-factor authentication for email and password sign-in (WHA-86): a code from an
// authenticator app, or a recovery code. People who sign in with Google use Google's own second
// step, so an account without a password has nothing to protect here.
//
// Signing in: the password earns a short-lived challenge, not a login token, and the challenge plus
// a code earns the token. Turning MFA off, replacing recovery codes and creating API keys each need
// a fresh code, so a stolen login token is not enough for them.

interface Executor { execute(query: SQL): Promise<{ rows: any[] }> }

/** What checking a code can answer. The v1 API returns these too, when creating a key. */
export type CodeFailure = 'mfa_required' | 'mfa_invalid' | 'mfa_reused' | 'mfa_rate_limited';
type SettingsFailure = 'challenge_expired' | 'not_signed_in' | 'mfa_enabled' | 'mfa_off' | 'google_only' | 'password_required' | 'password_wrong' | 'setup_needed' | 'unavailable';

export class MfaError extends Error {
  constructor(public status: number, public code: CodeFailure | SettingsFailure, message: string) { super(message); }
}

export const RECOVERY_CODE_COUNT = 10;
const CHALLENGE_SECONDS = 5 * 60;

// Every attempt counts, right or wrong. Three of a million codes are valid at any moment, so 50
// guesses a day find one about once in 18 years, and only for someone who has the password.
const CODE_LIMITS: Limit[] = [
  { name: 'mfa-code-15min', max: 10, windowSeconds: 900 },
  { name: 'mfa-code-day', max: 50, windowSeconds: 86_400 },
];
const PASSWORD_LIMITS: Limit[] = [{ name: 'mfa-password-15min', max: 10, windowSeconds: 900 }];

// Unlike the site's IP limit, this fails closed: if the counters cannot be written, no code is checked.
async function limitAttempts(db: Executor, userId: number, limits: Limit[]) {
  const over = (await hit(db, `user:${userId}`, limits)).filter(r => r.exceeded);
  if (!over.length) return;
  const minutes = Math.ceil(Math.max(...over.map(r => r.resetSeconds)) / 60);
  const wait = minutes > 90 ? `${Math.ceil(minutes / 60)} hours` : minutes === 1 ? 'a minute' : `${minutes} minutes`;
  throw new MfaError(429, 'mfa_rate_limited', `Too many attempts. Try again in ${wait}.`);
}

// ---- Recovery codes: about 49 random bits each, written as xxxxx-xxxxx without look-alike characters.

const RECOVERY_ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789';

function newRecoveryCode(): string {
  let code = '';
  while (code.length < 10) {
    for (const byte of randomBytes(16)) {
      // Bytes past the last whole multiple are skipped, so that every character is equally likely.
      if (byte < 256 - (256 % RECOVERY_ALPHABET.length) && code.length < 10) code += RECOVERY_ALPHABET[byte % RECOVERY_ALPHABET.length];
    }
  }
  return code;
}
const showRecoveryCode = (code: string) => `${code.slice(0, 5)}-${code.slice(5)}`;
const newRecoveryCodes = () => Array.from({ length: RECOVERY_CODE_COUNT }, newRecoveryCode);
const hashList = (userId: number, codes: string[]) => sql`string_to_array(${codes.map(c => hashRecoveryCode(userId, c)).join(',')}, ',')`;

// ---- Checking a code

/** True when signing in with a password must also ask for a code. */
export async function mfaEnabled(db: Executor, userId: number): Promise<boolean> {
  const { rows } = await db.execute(sql`SELECT 1 FROM user_mfa WHERE user_id = ${userId} AND enabled_at IS NOT NULL`);
  return rows.length === 1;
}

// Checks a code and uses it up. Each update repeats its condition, so of two requests with the same
// code only one can succeed.
export async function useCode(db: Executor, userId: number, input: unknown, now = Date.now()): Promise<'app' | 'recovery'> {
  const code = typeof input === 'string' ? input.replace(/[\s-]/g, '').toLowerCase() : '';
  if (!code) throw new MfaError(403, 'mfa_required', 'Enter the code from your authenticator app, or a recovery code.');
  await limitAttempts(db, userId, CODE_LIMITS);
  const wrong = new MfaError(403, 'mfa_invalid', 'That code is not right. Check the time on your phone, or use a recovery code.');

  if (/^\d{6}$/.test(code)) {
    const { rows } = await db.execute(sql`SELECT secret_encrypted FROM user_mfa WHERE user_id = ${userId} AND enabled_at IS NOT NULL`);
    const step = rows[0] ? matchingStep(decryptMfaSecret(userId, rows[0].secret_encrypted), code, now) : null;
    if (step === null) throw wrong;
    const used = await db.execute(sql`
      UPDATE user_mfa SET last_used_step = ${step}
      WHERE user_id = ${userId} AND enabled_at IS NOT NULL AND (last_used_step IS NULL OR last_used_step < ${step}) RETURNING user_id`);
    if (!used.rows.length) throw new MfaError(403, 'mfa_reused', 'That code has been used. Wait for the next one in your app.');
    return 'app';
  }

  if (code.length !== 10) throw wrong;
  const hash = hashRecoveryCode(userId, code);
  const used = await db.execute(sql`
    UPDATE user_mfa SET recovery_hashes = array_remove(recovery_hashes, ${hash}::text)
    WHERE user_id = ${userId} AND enabled_at IS NOT NULL AND ${hash}::text = ANY(recovery_hashes) RETURNING user_id`);
  if (!used.rows.length) throw wrong;
  return 'recovery';
}

/** For sensitive actions: does nothing for accounts without MFA, else needs a fresh code. */
export async function requireFreshCode(db: Executor, userId: number, code: unknown): Promise<void> {
  if (await mfaEnabled(db, userId)) await useCode(db, userId, code);
}

// ---- Signing in

// A challenge says "this user's password was right" for five minutes. It is signed with a key of its
// own, so it can never pass as a login token, and with the password hash, so it dies if that changes.
function challengeMac(payload: string, passwordHash: string): Buffer {
  const secret = process.env.SESSION_SECRET;
  if (!secret) throw new Error('SESSION_SECRET is not set; cannot sign in');
  const key = createHmac('sha256', secret).update('whatcyber-mfa-challenge').digest();
  return createHmac('sha256', key).update(`${payload}.${passwordHash}`).digest();
}

export function newChallenge(userId: number, passwordHash: string, now = Date.now()): string {
  const payload = `${userId}.${Math.floor(now / 1000) + CHALLENGE_SECONDS}`;
  return `${payload}.${challengeMac(payload, passwordHash).toString('base64url')}`;
}

// The second step of signing in. Returns the user's id once the challenge and the code are both good.
export async function completeChallenge(db: Executor, challenge: unknown, code: unknown, now = Date.now()): Promise<number> {
  const expired = new MfaError(401, 'challenge_expired', 'This sign-in took too long. Enter your password again.');
  const match = typeof challenge === 'string' ? /^(\d{1,10})\.(\d{1,12})\.([A-Za-z0-9_-]{43})$/.exec(challenge) : null;
  if (!match || Number(match[1]) > 2_147_483_647 || Number(match[2]) < now / 1000) throw expired;
  const userId = Number(match[1]);
  const { rows } = await db.execute(sql`SELECT password_hash FROM users WHERE id = ${userId}`);
  if (!rows[0]?.password_hash) throw expired;
  const expected = challengeMac(`${match[1]}.${match[2]}`, rows[0].password_hash);
  const given = Buffer.from(match[3], 'base64url');
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) throw expired;
  // Turned off since the password was checked, from another session: start again.
  if (!(await mfaEnabled(db, userId))) throw expired;
  await useCode(db, userId, code, now);
  return userId;
}

// ---- Settings

export interface MfaStatus {
  /** false for an account without a password: it can only sign in with Google. */
  hasPassword: boolean;
  google: boolean;
  enabled: boolean;
  recoveryCodesLeft: number;
}

export async function mfaStatus(db: Executor, userId: number): Promise<MfaStatus> {
  const { rows } = await db.execute(sql`
    SELECT u.password_hash IS NOT NULL AS has_password, u.google_id IS NOT NULL AS google,
           m.enabled_at IS NOT NULL AS enabled, coalesce(cardinality(m.recovery_hashes), 0)::int AS codes
    FROM users u LEFT JOIN user_mfa m ON m.user_id = u.id WHERE u.id = ${userId}`);
  if (!rows[0]) throw new MfaError(401, 'not_signed_in', 'Sign in again.');
  const enabled = rows[0].enabled === true;
  return { hasPassword: rows[0].has_password, google: rows[0].google, enabled, recoveryCodesLeft: enabled ? rows[0].codes : 0 };
}

const ALREADY_ON = () => new MfaError(409, 'mfa_enabled', 'Two-step sign-in is already on.');

// Starts setup and returns the secret, once. Nothing changes at sign-in until enableMfa. The password
// is asked for so that a stolen login token cannot be used to lock the owner out.
export async function startSetup(db: Executor, userId: number, password: unknown): Promise<{ secret: string; uri: string }> {
  const { rows } = await db.execute(sql`SELECT email, password_hash FROM users WHERE id = ${userId}`);
  if (!rows[0]) throw new MfaError(401, 'not_signed_in', 'Sign in again.');
  if (!rows[0].password_hash) {
    throw new MfaError(409, 'google_only', "You sign in with Google, so turn on 2-Step Verification in your Google account instead.");
  }
  if (typeof password !== 'string' || !password) throw new MfaError(400, 'password_required', 'Enter your password.');
  await limitAttempts(db, userId, PASSWORD_LIMITS);
  if (!(await verifyPassword(password, rows[0].password_hash))) throw new MfaError(403, 'password_wrong', 'That password is not right.');

  const secret = newTotpSecret();
  let encrypted: string;
  try {
    encrypted = encryptMfaSecret(userId, secret);
  } catch (error) {
    if (error instanceof MissingKeyError) throw new MfaError(503, 'unavailable', 'Two-step sign-in is not available right now.');
    throw error;
  }
  // Starting again replaces an unfinished setup, never one that is on.
  const saved = await db.execute(sql`
    INSERT INTO user_mfa (user_id, secret_encrypted) VALUES (${userId}, ${encrypted})
    ON CONFLICT (user_id) DO UPDATE SET secret_encrypted = EXCLUDED.secret_encrypted, created_at = now()
    WHERE user_mfa.enabled_at IS NULL RETURNING user_id`);
  if (!saved.rows.length) throw ALREADY_ON();
  return { secret, uri: otpauthUri(secret, rows[0].email) };
}

// Finishes setup once a code shows the app has the secret. Returns the recovery codes, once.
export async function enableMfa(db: Executor, userId: number, input: unknown, now = Date.now()): Promise<string[]> {
  const code = typeof input === 'string' ? input.replace(/\s/g, '') : '';
  const { rows } = await db.execute(sql`SELECT secret_encrypted, enabled_at FROM user_mfa WHERE user_id = ${userId}`);
  if (!rows[0]) throw new MfaError(409, 'setup_needed', 'Start setup again.');
  if (rows[0].enabled_at) throw ALREADY_ON();
  await limitAttempts(db, userId, CODE_LIMITS);
  const step = matchingStep(decryptMfaSecret(userId, rows[0].secret_encrypted), code, now);
  if (step === null) throw new MfaError(403, 'mfa_invalid', 'That code is not right. Check the time on your phone and try the current code.');
  const codes = newRecoveryCodes();
  // Only for the secret the code was checked against: another tab may have restarted setup.
  const saved = await db.execute(sql`
    UPDATE user_mfa SET enabled_at = now(), last_used_step = ${step}, recovery_hashes = ${hashList(userId, codes)}
    WHERE user_id = ${userId} AND enabled_at IS NULL AND secret_encrypted = ${rows[0].secret_encrypted} RETURNING user_id`);
  if (!saved.rows.length) throw new MfaError(409, 'setup_needed', 'Start setup again.');
  return codes.map(showRecoveryCode);
}

async function needEnabled(db: Executor, userId: number) {
  if (!(await mfaEnabled(db, userId))) throw new MfaError(409, 'mfa_off', 'Two-step sign-in is not on.');
}

export async function disableMfa(db: Executor, userId: number, code: unknown): Promise<void> {
  await needEnabled(db, userId);
  await useCode(db, userId, code);
  await db.execute(sql`DELETE FROM user_mfa WHERE user_id = ${userId}`);
}

/** Replaces every recovery code, used or not. */
export async function replaceRecoveryCodes(db: Executor, userId: number, code: unknown): Promise<string[]> {
  await needEnabled(db, userId);
  await useCode(db, userId, code);
  const codes = newRecoveryCodes();
  await db.execute(sql`UPDATE user_mfa SET recovery_hashes = ${hashList(userId, codes)} WHERE user_id = ${userId}`);
  return codes.map(showRecoveryCode);
}
