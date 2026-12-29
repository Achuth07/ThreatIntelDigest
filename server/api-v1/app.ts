import { OpenAPIHono } from '@hono/zod-openapi';
import { cors } from 'hono/cors';
import { requestId } from 'hono/request-id';
import { HTTPException } from 'hono/http-exception';
import type { Context } from 'hono';
import { pingRoute, pingHandler } from './routes/ping.js';
import { getDb } from '../db.js';
import { authenticateAdmin, type AdminIdentity } from './auth.js';
import { registerAccountKeyRoutes } from './routes/account-keys.js';
import { registerCveRoutes } from './routes/cves.js';
import { registerKevRoutes } from './routes/kev.js';
import { registerThreatActorRoutes } from './routes/threat-actors.js';
import { registerNewsRoutes } from './routes/news.js';
import { registerVendorRoutes } from './routes/vendors.js';
import { registerWeaknessRoutes } from './routes/weaknesses.js';
import { registerStatsRoutes } from './routes/stats.js';
import { registerChangeRoutes } from './routes/changes.js';
import { errorBody } from './lib/responses.js';
import { specJson } from './openapi.js';
import { ADMIN_LIMITS, IP_LIMITS, hashIp, hit, pruneOldWindows, rateLimitHeaders } from './rate-limit.js';
import { pruneOldUsage, quotaSubject, recordUsage } from './usage.js';
import { registerAccountUsageRoutes } from './routes/account-usage.js';
import { registerAdminRoutes } from './routes/admin.js';
import { registerMetaRoutes } from './routes/meta.js';
import { requestLog } from './request-log.js';
import { MCP_PATH, mcpPrecheck, registerMcp } from './mcp/server.js';
import { registerAccountChannelRoutes, registerNotificationLinkRoutes } from './routes/account-channels.js';

// Vercel sets x-real-ip and x-forwarded-for itself, so clients cannot choose their own address.
function clientIp(c: Context): string {
  return c.req.header('x-real-ip') || c.req.header('x-forwarded-for')?.split(',')[0]?.trim() || 'unknown';
}

// Runs work after the response is sent where the platform allows it (api/v1.ts passes a
// waitUntil), and inline otherwise, as in tests, so nothing is lost.
async function afterResponse(c: Context, task: Promise<unknown>): Promise<void> {
  let ctx: { waitUntil(promise: Promise<unknown>): void } | undefined;
  try { ctx = c.executionCtx; } catch { ctx = undefined; }
  if (ctx) ctx.waitUntil(task);
  else await task;
}

// The public v1 API (WHA-38): its own Vercel function (api/v1.ts), separate from the action-based
// handlers in api/index.ts. Routes, validation and the OpenAPI spec share one definition through
// @hono/zod-openapi. Route modules live in server/api-v1/routes/.

const PUBLIC_SPEC_PATH = /^\/(api\/)?v1\/openapi\.json$/;
// Public, but still limited per IP: it reads the database (at most once a minute per instance).
const PUBLIC_STATUS_PATH = /^\/(api\/)?v1\/status\/?$/;
// Confirm and unsubscribe links in alert emails (WHA-81): opened by people who are not signed in.
const PUBLIC_NOTIFICATION_PATH = /^\/(api\/)?v1\/notifications\/(confirm|unsubscribe)\/?$/;

export type ApiEnv = { Variables: { requestId: string; admin: AdminIdentity } };

export { errorBody } from './lib/responses.js';

// Exported so tests can read each route's response schemas from the OpenAPI registry.
export function createV1() {
  const v1 = new OpenAPIHono<ApiEnv>();
  v1.openapi(pingRoute, pingHandler);
  registerMetaRoutes(v1);
  registerAccountKeyRoutes(v1);
  registerAccountUsageRoutes(v1);
  registerCveRoutes(v1);
  registerKevRoutes(v1);
  registerThreatActorRoutes(v1);
  registerNewsRoutes(v1);
  registerVendorRoutes(v1);
  registerWeaknessRoutes(v1);
  registerStatsRoutes(v1);
  registerChangeRoutes(v1);
  // Public, so docs sites, Postman and SDK generators can fetch it without a key (WHA-70).
  v1.get('/openapi.json', c => {
    c.header('Cache-Control', 'public, max-age=300, s-maxage=3600');
    return c.body(specJson(v1), 200, { 'Content-Type': 'application/json; charset=utf-8' });
  });
  // Admin-only controls for the admin dashboard. Plain routes, so they stay out of the public spec.
  registerAdminRoutes(v1);
  // Alert channels (WHA-81): plain routes too, until WHA-92 puts them in the API.
  registerAccountChannelRoutes(v1);
  registerNotificationLinkRoutes(v1);
  return v1;
}

// Counts a request against its API key (WHA-47). Requests made with the site's session token are
// not counted: they come from Settings and the admin dashboard, not from integrations.
async function countUsage(c: Context<ApiEnv>, status: number): Promise<void> {
  const admin = c.get('admin');
  if (admin?.via !== 'key' || !admin.keyId) return;
  const task = recordUsage(getDb(), { keyId: admin.keyId, userId: admin.userId, path: c.req.path, status })
    .catch(error => console.error(`[api-v1] ${c.get('requestId')} usage not recorded`, error));
  await afterResponse(c, task);
}

export function createApp() {
  const app = new OpenAPIHono<ApiEnv>();

  // Every response carries an id to quote in support requests and logs.
  app.use('*', requestId({ generator: () => crypto.randomUUID() }));
  // One structured log line per request, with the final status and time taken (WHA-74).
  app.use('*', requestLog());

  // Public, key-based API: any origin may call it from a browser. No cookies are used, so a
  // wildcard origin is safe. Clients can read the rate-limit and caching headers.
  app.use('*', cors({
    origin: '*',
    allowMethods: ['GET', 'HEAD', 'POST', 'PATCH', 'DELETE', 'OPTIONS'],
    allowHeaders: ['Authorization', 'X-API-Key', 'If-None-Match', 'Content-Type', 'MCP-Protocol-Version', 'Mcp-Method', 'Mcp-Name'],
    exposeHeaders: ['RateLimit', 'RateLimit-Policy', 'RateLimit-Limit', 'RateLimit-Remaining', 'RateLimit-Reset', 'Retry-After', 'ETag', 'X-Request-Id', 'Server-Timing'],
    maxAge: 86400,
  }));

  // API responses are data, not pages; keep them out of search results. Server-Timing reports how
  // long the request took inside the function, separate from network time to the caller.
  app.use('*', async (c, next) => {
    const started = performance.now();
    await next();
    c.header('X-Robots-Tag', 'noindex');
    c.header('Server-Timing', `app;dur=${(performance.now() - started).toFixed(1)}`);
  });

  // Strict rate limiting, then admin-only access. CORS preflights were answered above. The
  // OpenAPI document is public and static, so it skips both and never touches the database.
  app.use('*', async (c, next) => {
    if (PUBLIC_SPEC_PATH.test(c.req.path)) return next();
    // MCP clients look here for a sign-in server when a key is refused. There is none.
    if (c.req.path.startsWith('/.well-known/')) return c.json(errorBody(c, 'not_found', 'Not found.'), 404);
    if (MCP_PATH.test(c.req.path)) {
      const refused = mcpPrecheck(c);
      if (refused) return refused;
    }
    const db = getDb();
    const send = (headers: Record<string, string>) => { for (const [key, value] of Object.entries(headers)) c.header(key, value); };
    try {
      const ipResults = await hit(db, `ip:${hashIp(clientIp(c))}`, IP_LIMITS);
      send(rateLimitHeaders(ipResults));
      if (ipResults.some(r => r.exceeded)) {
        return c.json(errorBody(c, 'rate_limited', 'Too many requests. Wait for the time in Retry-After.'), 429);
      }
      if (PUBLIC_STATUS_PATH.test(c.req.path) || PUBLIC_NOTIFICATION_PATH.test(c.req.path)) return next();

      const auth = await authenticateAdmin(db, c.req.header('authorization'), c.req.header('x-api-key'));
      if (!auth.ok) return c.json(errorBody(c, auth.code, auth.message), auth.status);
      c.set('admin', auth.admin);

      // An organization's keys share one quota (WHA-87).
      const adminResults = await hit(db, quotaSubject(auth.admin), ADMIN_LIMITS);
      const all = [...ipResults, ...adminResults];
      send(rateLimitHeaders(all));
      if (all.some(r => r.exceeded)) {
        const limited = c.json(errorBody(c, 'rate_limited', 'Too many requests. Wait for the time in Retry-After.'), 429);
        await countUsage(c, 429);
        return limited;
      }
      if (Math.random() < 0.01) {
        Promise.all([pruneOldWindows(db), pruneOldUsage(db)]).catch(error => console.error('[api-v1] counter cleanup failed', error));
      }
    } catch (error) {
      // Without the counters there is no limit to enforce, so refuse rather than let requests through.
      console.error(`[api-v1] ${c.get('requestId')} access check failed`, error);
      return c.json(errorBody(c, 'unavailable', 'The API is not accepting requests right now.'), 503);
    }
    await next();
    await countUsage(c, c.res.status);
  });

  // api.whatcyber.com/v1/... in production; /api/v1/... on the main domain and in previews.
  const v1 = createV1();
  registerMcp(app, v1); // Before /api/v1, which has a not-found answer of its own.
  app.route('/v1', v1);
  app.route('/api/v1', v1);

  app.notFound(c => c.json(errorBody(c, 'not_found', `No route for ${c.req.method} ${new URL(c.req.url).pathname}`), 404));
  app.onError((error, c) => {
    // Hono reports client mistakes it catches itself (malformed JSON, for example) as HTTPException 4xx.
    if (error instanceof HTTPException && error.status < 500) {
      return c.json(errorBody(c, 'validation_error', error.message || 'The request is not valid.'), error.status);
    }
    console.error(`[api-v1] ${c.get('requestId')}`, error);
    return c.json(errorBody(c, 'internal_error', 'Something went wrong. Quote the request id if you contact us.'), 500);
  });

  return app;
}

export const app = createApp();
