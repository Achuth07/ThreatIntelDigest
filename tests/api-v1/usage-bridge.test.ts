import { Readable } from 'node:stream';
import { afterEach, describe, expect, it } from 'vitest';
import handler from '../../api/v1.js';
import { useTestDb } from '../helpers/db.js';
import { apiKey } from '../helpers/request.js';

// Usage is counted after the response is sent (WHA-47). Through the real Vercel bridge, the count
// must still be written: handed to Vercel's waitUntil when it exists, awaited otherwise.

const testDb = useTestDb();
const CONTEXT = Symbol.for('@vercel/request-context');

function fakeExchange(key: string) {
  const req: any = Readable.from([]);
  req.method = 'GET';
  req.url = '/api/v1/cves?page_size=1';
  req.headers = { host: 'localhost', 'x-real-ip': '203.0.113.9', 'x-api-key': key };
  const res: any = { statusCode: 0, ended: false, appendHeader() {}, end() { res.ended = true; } };
  return { req, res };
}

const counted = async () => (await testDb.pg.query<any>('SELECT coalesce(sum(requests), 0)::int AS n FROM api_usage_daily')).rows[0].n;

afterEach(() => { delete (globalThis as any)[CONTEXT]; });

describe('usage through the Vercel bridge', () => {
  it('awaits the count when Vercel offers no waitUntil', async () => {
    const { req, res } = fakeExchange(await apiKey());
    await handler(req, res);
    expect(res.statusCode).toBe(200);
    expect(await counted()).toBe(1);
  });

  it('hands the count to Vercel\'s waitUntil after ending the response', async () => {
    const handed: Promise<unknown>[] = [];
    let endedFirst = false;
    const { req, res } = fakeExchange(await apiKey());
    (globalThis as any)[CONTEXT] = { get: () => ({ waitUntil: (p: Promise<unknown>) => { endedFirst = res.ended; handed.push(p); } }) };
    await handler(req, res);
    expect(handed).toHaveLength(1);
    expect(endedFirst).toBe(true);
    await Promise.all(handed);
    expect(await counted()).toBe(1);
  });
});
