import { createCipheriv, createDecipheriv, createHash, createHmac, hkdfSync, randomBytes, timingSafeEqual } from 'node:crypto';

// Encryption at rest for channel settings (WHA-81). Webhook URLs carry their own credentials (a
// Slack or Discord URL is enough to post as that channel), so they are treated as secrets:
// AES-256-GCM with NOTIFICATION_ENCRYPTION_KEY, 32 random bytes in base64. Generate one with
//   node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"
// The channel id is bound in as associated data, so a ciphertext copied onto another row fails to
// decrypt. Format: v1.<iv>.<tag>.<ciphertext>, base64url. The version leaves room for key rotation.

const VERSION = 'v1';

export class MissingKeyError extends Error {
  constructor() { super('NOTIFICATION_ENCRYPTION_KEY is not set, or is not 32 bytes of base64.'); }
}

function masterKey(): Buffer {
  const raw = process.env.NOTIFICATION_ENCRYPTION_KEY?.trim();
  const key = raw ? Buffer.from(raw, 'base64') : Buffer.alloc(0);
  if (key.length !== 32) throw new MissingKeyError();
  return key;
}

// Separate keys for separate jobs, derived from the one secret.
const derived = (purpose: string) => Buffer.from(hkdfSync('sha256', masterKey(), Buffer.alloc(0), `whatcyber-notifications:${purpose}`, 32));

export const encryptionConfigured = () => { try { masterKey(); return true; } catch { return false; } };

function seal(purpose: string, owner: string, text: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', derived(purpose), iv);
  cipher.setAAD(Buffer.from(owner));
  const ciphertext = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()]);
  return [VERSION, iv.toString('base64url'), cipher.getAuthTag().toString('base64url'), ciphertext.toString('base64url')].join('.');
}

function open(purpose: string, owner: string, value: string): string {
  const [version, iv, tag, ciphertext] = value.split('.');
  if (version !== VERSION || !iv || !tag || ciphertext === undefined) throw new Error('Unknown encrypted format');
  const decipher = createDecipheriv('aes-256-gcm', derived(purpose), Buffer.from(iv, 'base64url'));
  decipher.setAAD(Buffer.from(owner));
  decipher.setAuthTag(Buffer.from(tag, 'base64url'));
  return Buffer.concat([decipher.update(Buffer.from(ciphertext, 'base64url')), decipher.final()]).toString('utf8');
}

export const encryptConfig = (channelId: string, config: unknown) => seal('config', `channel:${channelId}`, JSON.stringify(config));
export const decryptConfig = <T>(channelId: string, value: string): T => JSON.parse(open('config', `channel:${channelId}`, value));

// Authenticator secrets and recovery codes (WHA-86): same master key, their own derived keys. A
// secret is bound to its user, and a recovery code's hash cannot be guessed from the table alone.
export const encryptMfaSecret = (userId: number, secret: string) => seal('mfa-secret', `user:${userId}`, secret);
export const decryptMfaSecret = (userId: number, value: string) => open('mfa-secret', `user:${userId}`, value);
export const hashRecoveryCode = (userId: number, code: string) => createHmac('sha256', derived('mfa-recovery')).update(`${userId}:${code}`).digest('hex');

// Unsubscribe links carry no state: the channel id and an HMAC of it. They never expire, as
// required for List-Unsubscribe, and only ever turn one channel off.
export function unsubscribeToken(channelId: string): string {
  const mac = createHmac('sha256', derived('unsubscribe')).update(channelId).digest('base64url').slice(0, 32);
  return `${channelId}.${mac}`;
}

export function verifyUnsubscribeToken(token: string): string | null {
  const [channelId, mac] = token.split('.');
  if (!channelId || !mac || !/^[0-9a-f-]{36}$/i.test(channelId)) return null;
  const expected = Buffer.from(unsubscribeToken(channelId).split('.')[1]);
  const given = Buffer.from(mac);
  return expected.length === given.length && timingSafeEqual(expected, given) ? channelId : null;
}

// Confirmation tokens are random; only their hash is stored.
export function newConfirmToken(): { token: string; hash: string } {
  const token = randomBytes(32).toString('base64url');
  return { token, hash: hashToken(token) };
}
export const hashToken = (token: string) => createHash('sha256').update(token).digest('hex');

export const newSigningSecret = () => `whsec_${randomBytes(32).toString('base64url')}`;

// Webhook signatures, in the style Stripe made familiar: the timestamp is signed with the body, so
// a captured request cannot be replayed later with a new timestamp. Receivers should reject
// timestamps more than five minutes old. Header: WhatCyber-Signature: t=<unix seconds>,v1=<hex>
export function signWebhook(secret: string, body: string, timestamp: number): string {
  const mac = createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex');
  return `t=${timestamp},v1=${mac}`;
}
