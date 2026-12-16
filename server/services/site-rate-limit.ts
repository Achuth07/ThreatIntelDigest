import { hashIp, hit, pruneOldWindows, type Limit } from '../api-v1/rate-limit.js';
import type { SQL } from 'drizzle-orm';

// Per-IP throttling for the site's internal API (api/index.ts, WHA-41). It shares the Postgres
// counters with the v1 API (api_rate_limits) under separate bucket names.
//
// The limits are generous on purpose: a person browsing quickly makes a few dozen requests a
// minute, and offices share one address. They stop bulk scraping, which would otherwise get
// around the v1 API's keys and quotas. Responses the CDN caches never reach the function, so
// they are not counted.

export const SITE_LIMITS: Limit[] = [
  { name: 'site-ip-minute', max: 300, windowSeconds: 60 },
  { name: 'site-ip-hour', max: 5000, windowSeconds: 3600 },
];

interface Executor { execute(query: SQL): Promise<{ rows: any[] }> }

// Email sign-ups get a much tighter limit on top (WHA-44): enough for a household or an office,
// too few to mass-create throwaway accounts.
export const SIGNUP_LIMITS: Limit[] = [
  { name: 'signup-ip-hour', max: 5, windowSeconds: 3600 },
  { name: 'signup-ip-day', max: 20, windowSeconds: 86_400 },
];

export function limitsFor(pathname: string, method: string | undefined): Limit[] {
  const isSignup = method === 'POST' && /^\/api\/auth\/email\/register\/?$/.test(pathname);
  return isSignup ? [...SITE_LIMITS, ...SIGNUP_LIMITS] : SITE_LIMITS;
}

// Requests that are never counted: CORS preflights, scheduled jobs (they carry CRON_SECRET and
// are checked separately), feeds or sitemaps that crawlers and feed readers poll, and routes that
// never use the database. Counting those would write to Postgres for nothing and wake the Neon
// compute: the visitor counter alone is called on every app load.
export function isExemptFromSiteLimit(pathname: string, method: string | undefined): boolean {
  return method === 'OPTIONS'
    || pathname.startsWith('/api/cron')
    || pathname.startsWith('/api/rss')
    || pathname.startsWith('/feeds/')
    || /^\/sitemap(?:-[a-z0-9-]+)?\.xml$/.test(pathname)
    || isNoDatabaseRoute(pathname);
}

// Routes served without Postgres: the visitor counter (CounterAPI), the threat map (R2) and a CVE's
// change history (R2).
const NO_DATABASE_ROUTES = [
  /^\/api\/visitor-count\/?$/,
  /^\/api\/map-data\/?$/,
  /^\/api\/vulnerabilities\/CVE-\d{4}-\d{4,}\/history$/,
];

export function isNoDatabaseRoute(pathname: string): boolean {
  return NO_DATABASE_ROUTES.some(route => route.test(pathname));
}

export function clientIp(headers: Record<string, string | string[] | undefined>): string {
  const first = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value);
  return first(headers['x-real-ip'])?.trim() || first(headers['x-forwarded-for'])?.split(',')[0]?.trim() || 'unknown';
}

export type SiteLimitResult = { blocked: false } | { blocked: true; retryAfter: number };

// Counts the request and says whether the IP is over a limit. If the counters cannot be read the
// request is let through: the site staying up matters more than throttling (the v1 API, which
// sells quotas, fails closed instead).
// db may be a function, so that failing to open the connection is also caught and allowed.
export async function checkSiteRateLimit(dbOrGetDb: Executor | (() => Executor), ip: string, limits: Limit[] = SITE_LIMITS): Promise<SiteLimitResult> {
  try {
    const db = typeof dbOrGetDb === 'function' ? dbOrGetDb() : dbOrGetDb;
    const results = await hit(db, `ip:${hashIp(ip)}`, limits);
    if (Math.random() < 0.005) pruneOldWindows(db).catch(error => console.error('[site-rate-limit] cleanup failed', error));
    const blocked = results.filter(r => r.exceeded);
    if (blocked.length === 0) return { blocked: false };
    // Sign-up floods are worth seeing in the logs (no raw IP: the bucket uses its hash).
    const signup = blocked.find(r => r.limit.name.startsWith('signup-'));
    if (signup) console.warn(`[site-rate-limit] sign-up limit ${signup.limit.name} reached (${signup.hits} attempts)`);
    return { blocked: true, retryAfter: Math.max(...blocked.map(r => r.resetSeconds)) };
  } catch (error) {
    console.error('[site-rate-limit] counters unavailable, allowing request', error);
    return { blocked: false };
  }
}
