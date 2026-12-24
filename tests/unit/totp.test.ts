import { describe, expect, it } from 'vitest';
import { base32, codeForStep, fromBase32, matchingStep, newTotpSecret, otpauthUri, stepAt } from '../../server/auth/totp.js';

// The SHA-1 secret of RFC 6238, appendix B.
const SECRET = base32(Buffer.from('12345678901234567890'));

describe('authenticator codes', () => {
  // The RFC lists 8-digit codes; the last 6 digits are the 6-digit ones.
  it.each([
    [59, '94287082'], [1111111109, '07081804'], [1111111111, '14050471'],
    [1234567890, '89005924'], [2000000000, '69279037'], [20000000000, '65353130'],
  ])('matches the RFC 6238 code at %i seconds', (seconds, code) => {
    expect(codeForStep(SECRET, stepAt(seconds * 1000))).toBe(code.slice(2));
  });

  it('encodes base32 as RFC 4648 does, and back', () => {
    expect(base32(Buffer.from('foobar'))).toBe('MZXW6YTBOI');
    expect(base32(Buffer.from('fooba'))).toBe('MZXW6YTB');
    for (let i = 0; i < 20; i++) {
      const secret = newTotpSecret();
      expect(secret).toMatch(/^[A-Z2-7]{32}$/);
      expect(base32(fromBase32(secret))).toBe(secret);
    }
  });

  it('accepts one step either side and no further', () => {
    const now = 1_800_000_000_000, step = stepAt(now);
    for (const offset of [-1, 0, 1]) expect(matchingStep(SECRET, codeForStep(SECRET, step + offset), now)).toBe(step + offset);
    for (const offset of [-2, 2]) expect(matchingStep(SECRET, codeForStep(SECRET, step + offset), now)).toBeNull();
    for (const bad of ['', '12345', '1234567', 'abcdef']) expect(matchingStep(SECRET, bad, now)).toBeNull();
  });

  it('writes a link that apps can read', () => {
    const url = new URL(otpauthUri(SECRET, 'a+b@example.com'));
    expect(url.protocol).toBe('otpauth:');
    expect(decodeURIComponent(url.pathname)).toMatch(/WhatCyber:a\+b@example\.com$/);
    expect(Object.fromEntries(url.searchParams)).toEqual({ secret: SECRET, issuer: 'WhatCyber', algorithm: 'SHA1', digits: '6', period: '30' });
  });
});
