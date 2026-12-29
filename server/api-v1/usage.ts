import { sql, type SQL } from 'drizzle-orm';
import { ADMIN_LIMITS } from './rate-limit.js';

// API usage per key (WHA-47). Each request made with an API key adds 1 to a daily counter row in
// api_usage_daily (migrations/019_api_usage.sql): one upsert, after the response has been sent.
// Only the route group and status group are kept, never paths, query strings or bodies.

interface Executor { execute(query: SQL): Promise<{ rows: any[] }> }

export const ROUTE_GROUPS = ['cves', 'kev', 'vendors', 'weaknesses', 'stats', 'malware', 'threat-actors', 'news', 'changes', 'sources', 'account', 'ping', 'mcp'] as const;
export type RouteGroup = (typeof ROUTE_GROUPS)[number] | 'other';
export const STATUS_GROUPS = ['2xx', '3xx', '4xx', '429', '5xx'] as const;
export type StatusGroup = (typeof STATUS_GROUPS)[number];

// Daily rows are kept for 13 months.
export const RETENTION_MONTHS = 13;

// The first path segment after /v1, from a fixed list, so arbitrary paths never reach the table.
export function routeGroup(path: string): RouteGroup {
  if (/^\/mcp\/?$/.test(path)) return 'mcp';
  const segment = path.match(/^\/(?:api\/)?v1\/([^/?#]+)/)?.[1];
  return (ROUTE_GROUPS as readonly string[]).includes(segment ?? '') ? (segment as RouteGroup) : 'other';
}

export function statusGroup(status: number): StatusGroup {
  if (status === 429) return '429';
  if (status >= 500) return '5xx';
  if (status >= 400) return '4xx';
  if (status >= 300) return '3xx';
  return '2xx';
}

export const utcDay = (now: number) => new Date(now).toISOString().slice(0, 10);

export interface UsageEvent { keyId: string; userId: number; path: string; status: number; now?: number }

export async function recordUsage(db: Executor, event: UsageEvent): Promise<void> {
  await db.execute(sql`
    INSERT INTO api_usage_daily (day, key_id, user_id, route_group, status_group, requests)
    VALUES (${utcDay(event.now ?? Date.now())}::date, ${event.keyId}, ${event.userId}, ${routeGroup(event.path)}, ${statusGroup(event.status)}, 1)
    ON CONFLICT (day, key_id, route_group, status_group) DO UPDATE SET requests = api_usage_daily.requests + 1
  `);
}

export async function pruneOldUsage(db: Executor): Promise<void> {
  await db.execute(sql`DELETE FROM api_usage_daily WHERE day < (current_date - make_interval(months => ${RETENTION_MONTHS}))`);
}

export interface DayUsage { date: string; requests: number; errors: number; rate_limited: number }

// Oldest first, one entry for every day in the range, including days with no requests.
function fillDays(rows: any[], days: number, now: number): DayUsage[] {
  const byDay = new Map(rows.map(row => [String(row.day instanceof Date ? row.day.toISOString().slice(0, 10) : row.day).slice(0, 10), row]));
  const out: DayUsage[] = [];
  for (let i = days - 1; i >= 0; i--) {
    const date = utcDay(now - i * 86_400_000);
    const row = byDay.get(date);
    out.push({ date, requests: Number(row?.requests ?? 0), errors: Number(row?.errors ?? 0), rate_limited: Number(row?.rate_limited ?? 0) });
  }
  return out;
}

const firstDay = (days: number, now: number) => utcDay(now - (days - 1) * 86_400_000);

// errors counts 4xx and 5xx, not 429: rate limiting is reported on its own.
const DAY_TOTALS = sql`
  sum(requests)::int AS requests,
  coalesce(sum(requests) FILTER (WHERE status_group IN ('4xx', '5xx')), 0)::int AS errors,
  coalesce(sum(requests) FILTER (WHERE status_group = '429'), 0)::int AS rate_limited`;

export interface QuotaUsage { name: string; limit: number; window_seconds: number; used: number; remaining: number; resets_at: string }

/**
 * Whose quota a request counts against: the organization's for its keys (shared by all of them,
 * WHA-87), otherwise the person's.
 */
export const quotaSubject = (identity: { userId: number; organizationId?: string | null }) =>
  identity.organizationId ? `org:${identity.organizationId}` : `admin:${identity.userId}`;

// Where the account (or organization) stands against each of its limits right now, read from the rate-limit counters.
export async function quotaFor(db: Executor, identity: { userId: number; organizationId?: string | null }, now = Date.now()): Promise<QuotaUsage[]> {
  const subject = quotaSubject(identity);
  const windows = ADMIN_LIMITS.map(limit => {
    const start = Math.floor(now / 1000 / limit.windowSeconds) * limit.windowSeconds;
    return { limit, start, bucket: `${limit.name}:${subject}` };
  });
  const { rows } = await db.execute(sql`
    SELECT bucket, hits FROM api_rate_limits
    WHERE ${sql.join(windows.map(w => sql`(bucket = ${w.bucket} AND window_start = to_timestamp(${w.start}))`), sql` OR `)}
  `);
  const hits = new Map(rows.map(row => [row.bucket as string, Number(row.hits)]));
  return windows.map(({ limit, start, bucket }) => {
    const used = Math.min(hits.get(bucket) ?? 0, limit.max);
    return {
      name: limit.name.replace(/^admin-/, ''),
      limit: limit.max,
      window_seconds: limit.windowSeconds,
      used,
      remaining: limit.max - used,
      resets_at: new Date((start + limit.windowSeconds) * 1000).toISOString(),
    };
  });
}

export interface KeyUsage { key_id: string; name: string | null; requests: number; errors: number; rate_limited: number }

export interface AccountUsage {
  days: DayUsage[];
  keys: KeyUsage[];
  routes: { route_group: RouteGroup; requests: number }[];
  totals: { requests: number; errors: number; rate_limited: number };
}

export async function usageForUser(db: Executor, userId: number, days: number, now = Date.now()): Promise<AccountUsage> {
  const from = firstDay(days, now);
  const [daily, keys, routes] = await Promise.all([
    db.execute(sql`SELECT day::text AS day, ${DAY_TOTALS} FROM api_usage_daily WHERE user_id = ${userId} AND day >= ${from}::date GROUP BY day`),
    db.execute(sql`
      SELECT u.key_id, k.name, ${DAY_TOTALS}
      FROM api_usage_daily u LEFT JOIN api_keys k ON k.key_id = u.key_id
      WHERE u.user_id = ${userId} AND u.day >= ${from}::date
      GROUP BY u.key_id, k.name ORDER BY requests DESC, u.key_id`),
    db.execute(sql`
      SELECT route_group, sum(requests)::int AS requests FROM api_usage_daily
      WHERE user_id = ${userId} AND day >= ${from}::date
      GROUP BY route_group ORDER BY requests DESC, route_group`),
  ]);
  const dayList = fillDays(daily.rows, days, now);
  return {
    days: dayList,
    keys: keys.rows.map(row => ({ key_id: row.key_id, name: row.name ?? null, requests: Number(row.requests), errors: Number(row.errors), rate_limited: Number(row.rate_limited) })),
    routes: routes.rows.map(row => ({ route_group: row.route_group, requests: Number(row.requests) })),
    totals: dayList.reduce((t, d) => ({ requests: t.requests + d.requests, errors: t.errors + d.errors, rate_limited: t.rate_limited + d.rate_limited }), { requests: 0, errors: 0, rate_limited: 0 }),
  };
}

export interface AdminKeyUsage extends KeyUsage {
  user_id: number;
  email: string | null;
  status: 'active' | 'suspended' | 'revoked' | 'expired' | 'deleted';
  user_suspended: boolean;
  last_used_at: string | null;
}

export interface AdminUsage {
  days: DayUsage[];
  totals: { requests: number; errors: number; rate_limited: number; error_rate: number; active_keys: number };
  top_keys: AdminKeyUsage[];
  suspended_users: { user_id: number; email: string | null; reason: string | null; suspended_at: string }[];
}

const iso = (value: unknown) => (value == null ? null : new Date(value as string).toISOString());

export async function adminUsage(db: Executor, days: number, limit = 25, now = Date.now()): Promise<AdminUsage> {
  const from = firstDay(days, now);
  const [daily, top, suspended] = await Promise.all([
    db.execute(sql`SELECT day::text AS day, ${DAY_TOTALS} FROM api_usage_daily WHERE day >= ${from}::date GROUP BY day`),
    db.execute(sql`
      SELECT t.*, k.name, k.revoked_at, k.suspended_at, k.expires_at, k.last_used_at, k.id AS key_uuid,
             u.email, (s.user_id IS NOT NULL) AS user_suspended
      FROM (
        SELECT key_id, user_id, ${DAY_TOTALS}
        FROM api_usage_daily WHERE day >= ${from}::date
        GROUP BY key_id, user_id
      ) t
      LEFT JOIN api_keys k ON k.key_id = t.key_id
      LEFT JOIN users u ON u.id = t.user_id
      LEFT JOIN api_user_suspensions s ON s.user_id = t.user_id
      ORDER BY t.requests DESC, t.key_id
      LIMIT ${limit}`),
    db.execute(sql`
      SELECT s.user_id, u.email, s.reason, s.suspended_at
      FROM api_user_suspensions s LEFT JOIN users u ON u.id = s.user_id
      ORDER BY s.suspended_at DESC`),
  ]);
  const dayList = fillDays(daily.rows, days, now);
  const sum = dayList.reduce((t, d) => ({ requests: t.requests + d.requests, errors: t.errors + d.errors, rate_limited: t.rate_limited + d.rate_limited }), { requests: 0, errors: 0, rate_limited: 0 });
  return {
    days: dayList,
    totals: { ...sum, error_rate: sum.requests ? sum.errors / sum.requests : 0, active_keys: top.rows.length },
    top_keys: top.rows.map(row => ({
      key_id: row.key_id,
      name: row.name ?? null,
      user_id: Number(row.user_id),
      email: row.email ?? null,
      requests: Number(row.requests),
      errors: Number(row.errors),
      rate_limited: Number(row.rate_limited),
      status: row.key_uuid == null ? 'deleted'
        : row.revoked_at ? 'revoked'
        : row.suspended_at ? 'suspended'
        : row.expires_at && new Date(row.expires_at).getTime() <= now ? 'expired'
        : 'active',
      user_suspended: row.user_suspended === true,
      last_used_at: iso(row.last_used_at),
    })),
    suspended_users: suspended.rows.map(row => ({ user_id: Number(row.user_id), email: row.email ?? null, reason: row.reason ?? null, suspended_at: iso(row.suspended_at)! })),
  };
}

// Admin controls. Each returns false when there was nothing to change.
export async function setKeySuspended(db: Executor, keyId: string, suspended: boolean): Promise<boolean> {
  const { rows } = suspended
    ? await db.execute(sql`UPDATE api_keys SET suspended_at = now() WHERE key_id = ${keyId} AND revoked_at IS NULL AND suspended_at IS NULL RETURNING key_id`)
    : await db.execute(sql`UPDATE api_keys SET suspended_at = NULL WHERE key_id = ${keyId} AND revoked_at IS NULL AND suspended_at IS NOT NULL RETURNING key_id`);
  return rows.length > 0;
}

export async function adminRevokeKey(db: Executor, keyId: string): Promise<boolean> {
  const { rows } = await db.execute(sql`UPDATE api_keys SET revoked_at = now() WHERE key_id = ${keyId} AND revoked_at IS NULL RETURNING key_id`);
  return rows.length > 0;
}

export async function setUserSuspended(db: Executor, userId: number, suspended: boolean, reason?: string | null): Promise<boolean> {
  const { rows } = suspended
    ? await db.execute(sql`
        INSERT INTO api_user_suspensions (user_id, reason)
        SELECT id, ${reason ?? null} FROM users WHERE id = ${userId}
        ON CONFLICT (user_id) DO NOTHING RETURNING user_id`)
    : await db.execute(sql`DELETE FROM api_user_suspensions WHERE user_id = ${userId} RETURNING user_id`);
  return rows.length > 0;
}
