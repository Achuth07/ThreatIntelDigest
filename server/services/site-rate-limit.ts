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
    || NO_DATABASE_ROUTES.some(route => route.test(pathname));
}

// Routes served without Postgres: the visitor counter (CounterAPI), the threat map (R2) and a CVE's
// change history (R2).
const NO_DATABASE_ROUTES = [
  /^\/api\/visitor-count\/?$/,
  /^\/api\/map-data\/?$/,
  /^\/api\/vulnerabilities\/CVE-\d{4}-\d{4,}\/history$/,
];

export function clientIp(headers: Record<string, string | string[] | undefined>): string {
  const first = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value);
  return first(headers['x-real-ip'])?.trim() || first(headers['x-forwarded-for'])?.split(',')[0]?.trim() || 'unknown';
}

export type SiteLimitResult = { blocked: false } | { blocked: true; retryAfter: number };

// Counts the request and says whether the IP is over a limit. If the counters cannot be read the
// request is let through: the site staying up matters more than throttling (the v1 API, which
// sells quotas, fails closed instead).
// db may be a function, so that failing to open the connection is also caught and allowed.
export async function checkSiteRateLimit(dbOrGetDb: Executor | (() => Executor), ip: string): Promise<SiteLimitResult> {
  try {
    const db = typeof dbOrGetDb === 'function' ? dbOrGetDb() : dbOrGetDb;
    const results = await hit(db, `ip:${hashIp(ip)}`, SITE_LIMITS);
    if (Math.random() < 0.005) pruneOldWindows(db).catch(error => console.error('[site-rate-limit] cleanup failed', error));
    const blocked = results.filter(r => r.exceeded);
    if (blocked.length === 0) return { blocked: false };
    return { blocked: true, retryAfter: Math.max(...blocked.map(r => r.resetSeconds)) };
  } catch (error) {
    console.error('[site-rate-limit] counters unavailable, allowing request', error);
    return { blocked: false };
  }
}
