import { createHash, createHmac, timingSafeEqual } from 'node:crypto';

// Opaque, signed cursors for keyset paging (WHA-67). A cursor is base64url JSON of a position plus
// a fingerprint of the filters it was made with, followed by an HMAC, so clients cannot forge
// positions or reuse a cursor with different filters.

export interface CursorPayload { [key: string]: string | number }

const secret = () => {
  const value = process.env.SESSION_SECRET;
  if (!value) throw new Error('SESSION_SECRET is not set');
  return value;
};

const sign = (body: string) => createHmac('sha256', secret()).update(`cursor:${body}`).digest('base64url').slice(0, 22);

export function encodeCursor(payload: CursorPayload): string {
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  return `${body}.${sign(body)}`;
}

export function decodeCursor(cursor: string): CursorPayload | null {
  const [body, signature, extra] = cursor.split('.');
  if (!body || !signature || extra !== undefined) return null;
  const expected = Buffer.from(sign(body));
  const actual = Buffer.from(signature);
  if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) return null;
  try {
    const payload = JSON.parse(Buffer.from(body, 'base64url').toString());
    return payload && typeof payload === 'object' && !Array.isArray(payload) ? payload : null;
  } catch {
    return null;
  }
}

// A short fingerprint of the filters a cursor belongs to (paging parameters excluded).
export function filterKey(query: Record<string, unknown>, exclude: readonly string[]): string {
  const entries = Object.entries(query)
    .filter(([key, value]) => !exclude.includes(key) && value !== undefined && value !== '')
    .sort(([a], [b]) => a.localeCompare(b));
  return createHash('sha256').update(JSON.stringify(entries)).digest('base64url').slice(0, 12);
}
