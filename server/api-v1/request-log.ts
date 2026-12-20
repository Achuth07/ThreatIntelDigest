import type { Context, MiddlewareHandler } from 'hono';
import type { AdminIdentity } from './auth.js';

// One structured log line per v1 request (WHA-74). It goes to the function's log (Vercel keeps it)
// and, when BETTERSTACK_SOURCE_TOKEN and BETTERSTACK_INGEST_URL are set, to Better Stack, which
// keeps it for searching and alerts. Sent after the response, so callers never wait for it, and it
// never touches the database.
//
// Kept deliberately small: the route pattern (not the path, query or body), the status, the time
// taken and which key made the request. Never the key's secret, the session token or the IP.

export interface RequestLogLine {
  dt: string;
  request_id: string;
  method: string;
  route: string;
  status: number;
  duration_ms: number;
  auth: 'key' | 'session' | 'none';
  key_id: string | null;
  user_id: number | null;
  region: string | null;
}

export interface LogSink { send(line: RequestLogLine): Promise<void> }

// The route pattern Hono matched, e.g. /v1/cves/:id, so ids and query strings stay out of logs.
// Unmatched paths are all logged as "unmatched".
export function routePattern(c: Context): string {
  const pattern = c.req.routePath;
  return pattern && pattern !== '*' && pattern !== '/*' ? pattern : 'unmatched';
}

export function buildLogLine(c: Context, status: number, durationMs: number, now = Date.now()): RequestLogLine {
  const admin = c.get('admin') as AdminIdentity | undefined;
  return {
    dt: new Date(now).toISOString(),
    request_id: String(c.get('requestId') ?? ''),
    method: c.req.method,
    route: routePattern(c),
    status,
    duration_ms: Math.round(durationMs * 10) / 10,
    auth: admin ? admin.via : 'none',
    key_id: admin?.via === 'key' ? admin.keyId ?? null : null,
    user_id: admin?.userId ?? null,
    region: process.env.VERCEL_REGION ?? null,
  };
}

// Better Stack's HTTP ingest: POST a JSON object to the source's ingesting host with its token.
export function betterStackSink(env: NodeJS.ProcessEnv = process.env, fetchImpl: typeof fetch = fetch): LogSink | null {
  const token = env.BETTERSTACK_SOURCE_TOKEN;
  const url = env.BETTERSTACK_INGEST_URL;
  if (!token || !url) return null;
  return {
    async send(line) {
      const response = await fetchImpl(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify(line),
        signal: AbortSignal.timeout(2_000),
      });
      if (!response.ok) throw new Error(`Better Stack answered ${response.status}`);
    },
  };
}

function afterResponse(c: Context, task: Promise<unknown>): Promise<void> | void {
  let ctx: { waitUntil(promise: Promise<unknown>): void } | undefined;
  try { ctx = c.executionCtx; } catch { ctx = undefined; }
  if (ctx) ctx.waitUntil(task);
  else return task.then(() => undefined);
}

// Tests make thousands of requests; they only print these lines when asked to.
const writeLine = (text: string) => { if (!process.env.VITEST || process.env.LOG_API_REQUESTS) console.log(text); };

export function requestLog(sink: LogSink | null = betterStackSink(), write: (text: string) => void = writeLine): MiddlewareHandler {
  return async (c, next) => {
    const started = performance.now();
    await next();
    const line = buildLogLine(c, c.res.status, performance.now() - started);
    write(JSON.stringify({ api_request: line }));
    if (!sink) return;
    const task = sink.send(line).catch(error => console.error(`[api-v1] ${line.request_id} log not sent to Better Stack:`, error instanceof Error ? error.message : error));
    await afterResponse(c, task);
  };
}
