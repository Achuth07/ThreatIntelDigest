import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import { requestId } from 'hono/request-id';
import { useTestDb } from '../helpers/db.js';
import { apiKey, call } from '../helpers/request.js';
import { betterStackSink, requestLog, type RequestLogLine } from '../../server/api-v1/request-log.js';

const testDb = useTestDb();
beforeEach(async () => { await testDb.pg.exec('DELETE FROM api_keys'); });

// Captures the lines the real app writes to the function log.
function captureLog() {
  process.env.LOG_API_REQUESTS = '1';
  const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
  return {
    lines: () => spy.mock.calls.map(([text]) => String(text)).filter(t => t.startsWith('{"api_request"')).map(t => JSON.parse(t).api_request as RequestLogLine),
    raw: () => spy.mock.calls.map(([text]) => String(text)).join('\n'),
  };
}
afterEach(() => { delete process.env.LOG_API_REQUESTS; vi.restoreAllMocks(); });

describe('request log (WHA-74)', () => {
  it('writes one line per request with the route pattern, status, time and key, never the secret', async () => {
    const key = await apiKey(['catalog:read']);
    const log = captureLog();
    const response = await call('/v1/cves/CVE-2099-0001?include=references', { key });
    const lines = log.lines();
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({
      method: 'GET', route: '/v1/cves/:id', status: response.status, auth: 'key',
      key_id: key.slice('wc_live_'.length).split('.')[0], request_id: response.headers.get('x-request-id'),
    });
    expect(lines[0].duration_ms).toBeGreaterThanOrEqual(0);
    expect(log.raw()).not.toContain(key);
    expect(log.raw()).not.toContain('CVE-2099-0001');
    expect(log.raw()).not.toContain('include=');
  });

  it('logs refused and unknown requests too', async () => {
    const log = captureLog();
    await call('/v1/cves');
    await call('/v1/no-such-thing/123', { key: await apiKey(['catalog:read']) });
    expect(log.lines().map(l => [l.status, l.auth, l.route])).toEqual([[401, 'none', expect.any(String)], [404, 'key', 'unmatched']]);
  });
});

describe('request log middleware', () => {
  function appWith(sink: { send: (line: RequestLogLine) => Promise<void> }, written: string[]) {
    const app = new Hono();
    app.use('*', requestId());
    app.use('*', requestLog(sink, text => written.push(text)));
    app.get('/v1/things/:id', c => c.json({ ok: true }));
    app.get('/v1/broken', () => { throw new Error('boom'); });
    app.onError((_, c) => c.json({ error: true }, 500));
    return app;
  }

  it('sends the same line to the sink, including for errors', async () => {
    const sent: RequestLogLine[] = []; const written: string[] = [];
    const app = appWith({ send: async line => { sent.push(line); } }, written);
    await app.request('/v1/things/42');
    await app.request('/v1/broken');
    expect(sent.map(l => [l.route, l.status])).toEqual([['/v1/things/:id', 200], ['/v1/broken', 500]]);
    expect(written.map(t => JSON.parse(t).api_request)).toEqual(sent);
  });

  it('a failing sink never fails the request', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const app = appWith({ send: async () => { throw new Error('Better Stack is down'); } }, []);
    expect((await app.request('/v1/things/1')).status).toBe(200);
  });
});

describe('betterStackSink', () => {
  it('is off unless both settings are present', () => {
    expect(betterStackSink({})).toBeNull();
    expect(betterStackSink({ BETTERSTACK_SOURCE_TOKEN: 't' })).toBeNull();
  });

  it('posts the line as JSON with the source token', async () => {
    const fetchImpl = vi.fn(async () => new Response(null, { status: 202 }));
    const sink = betterStackSink({ BETTERSTACK_SOURCE_TOKEN: 'tok', BETTERSTACK_INGEST_URL: 'https://in.example.test' }, fetchImpl as any)!;
    await sink.send({ route: '/v1/ping' } as RequestLogLine);
    const [url, init] = fetchImpl.mock.calls[0] as any[];
    expect(url).toBe('https://in.example.test');
    expect(init.headers).toMatchObject({ Authorization: 'Bearer tok', 'Content-Type': 'application/json' });
    expect(JSON.parse(init.body)).toEqual({ route: '/v1/ping' });
  });

  it('reports a refused upload', async () => {
    const sink = betterStackSink({ BETTERSTACK_SOURCE_TOKEN: 't', BETTERSTACK_INGEST_URL: 'https://in.example.test' }, (async () => new Response(null, { status: 401 })) as any)!;
    await expect(sink.send({} as RequestLogLine)).rejects.toThrow('401');
  });
});
