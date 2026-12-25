import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

// Time-based one-time codes (RFC 6238), with the settings every authenticator app supports:
// SHA-1, 6 digits, a new code every 30 seconds.

const STEP_SECONDS = 30;
const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export function base32(bytes: Buffer): string {
  let bits = 0, value = 0, out = '';
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) { out += ALPHABET[(value >>> (bits - 5)) & 31]; bits -= 5; }
    value &= (1 << bits) - 1;
  }
  return bits ? out + ALPHABET[(value << (5 - bits)) & 31] : out;
}

export function fromBase32(text: string): Buffer {
  let bits = 0, value = 0;
  const out: number[] = [];
  for (const char of text) {
    const index = ALPHABET.indexOf(char);
    if (index < 0) throw new Error('Not base32');
    value = (value << 5) | index;
    bits += 5;
    if (bits >= 8) { out.push((value >>> (bits - 8)) & 255); bits -= 8; }
    value &= (1 << bits) - 1;
  }
  return Buffer.from(out);
}

/** 160 random bits, as RFC 4226 recommends: 32 characters to type if the QR code cannot be scanned. */
export const newTotpSecret = () => base32(randomBytes(20));

export const stepAt = (now = Date.now()) => Math.floor(now / 1000 / STEP_SECONDS);

export function codeForStep(secret: string, step: number): string {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const mac = createHmac('sha1', fromBase32(secret)).update(counter).digest();
  const offset = mac[mac.length - 1] & 15;
  return String((mac.readUInt32BE(offset) & 0x7fffffff) % 1_000_000).padStart(6, '0');
}

// The step the code belongs to, or null. One step either side is accepted, for clocks that are
// slightly off and codes typed as they change.
export function matchingStep(secret: string, code: string, now = Date.now()): number | null {
  if (!/^\d{6}$/.test(code)) return null;
  const given = Buffer.from(code);
  const current = stepAt(now);
  let match: number | null = null;
  for (const step of [current - 1, current, current + 1]) {
    if (timingSafeEqual(Buffer.from(codeForStep(secret, step)), given)) match = step;
  }
  return match;
}

/** What the QR code holds. The account name tells people with several accounts which one it is. */
export function otpauthUri(secret: string, email: string): string {
  return `otpauth://totp/${encodeURIComponent('WhatCyber')}:${encodeURIComponent(email)}?secret=${secret}&issuer=WhatCyber&algorithm=SHA1&digits=6&period=30`;
}
