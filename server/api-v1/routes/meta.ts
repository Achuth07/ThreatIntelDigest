import { createRoute, z, type OpenAPIHono } from '@hono/zod-openapi';
import { sql } from 'drizzle-orm';
import { getDb } from '../../db.js';
import { DATA_SOURCES } from '../lib/data-sources.js';
import { DATASETS, datasetReports, overallStatus, type DatasetReport } from '../../services/dataset-status.js';
import { READ_SCOPES } from '../api-keys.js';
import { quotaFor, utcDay } from '../usage.js';
import { ErrorSchema, errorBody } from '../lib/responses.js';
import type { ApiEnv } from '../app.js';

// GET /v1/me and GET /v1/status (WHA-65).
// /me tells a key's owner what the key is and where it stands. It reveals nothing beyond the
// key's own account. /status needs no key: it tells automated consumers whether each dataset is
// being refreshed, so "no new data" can be told apart from "the feed stopped".

const json = <T extends z.ZodTypeAny>(schema: T, description: string) => ({ description, content: { 'application/json': { schema } } });

export const PLAN = { id: 'beta', name: 'Private beta' } as const;

const Quota = z.object({
  name: z.string().openapi({ example: 'day' }),
  limit: z.number().int(),
  window_seconds: z.number().int(),
  used: z.number().int(),
  remaining: z.number().int(),
  resets_at: z.string().datetime(),
});

const MeResponse = z.object({
  key: z.object({
    key_id: z.string(),
    name: z.string(),
    scopes: z.array(z.enum(READ_SCOPES)),
    created_at: z.string().datetime(),
    expires_at: z.string().datetime().nullable(),
  }),
  plan: z.object({ id: z.string(), name: z.string() }),
  limits: z.array(Quota).openapi({ description: 'Each account limit, with what is used in the current window. Shared by all of the account\'s keys.' }),
  usage_today: z.object({
    date: z.string(),
    requests: z.number().int(),
    errors: z.number().int(),
    rate_limited: z.number().int(),
  }).openapi({ description: 'This key\'s requests so far today (UTC), not counting this one.' }),
}).openapi('Me');

const meRoute = createRoute({
  method: 'get', path: '/me', tags: ['Meta'], summary: 'Describe the API key you are using',
  description: 'The key\'s name, scopes and expiry, the plan, each limit with what is used in the current window, and this key\'s requests today. Use it to check a key works and to see how much quota is left.',
  responses: {
    200: json(MeResponse, 'Your key'),
    403: json(ErrorSchema, 'Called with a session token instead of an API key'),
  },
});

const DatasetSchema = z.object({
  id: z.enum(DATASETS.map(d => d.id) as [string, ...string[]]),
  name: z.string(),
  status: z.enum(['ok', 'degraded', 'unknown']).openapi({ description: 'degraded: no successful sync within stale_after_hours, or the latest sync failed. unknown: no sync recorded yet.' }),
  last_synced_at: z.string().datetime().nullable().openapi({ description: 'When we last refreshed this dataset successfully. A recent time with no new records means the source had nothing new.' }),
  record_count: z.number().int().nullable(),
  source_updated_at: z.string().datetime().nullable().openapi({ description: 'When the source last published, where it says so (CISA KEV release date, EPSS score date).' }),
  stale_after_hours: z.number().int().nullable().openapi({ description: 'How long without a successful sync before the dataset is degraded. null: never stale.' }),
  schedule: z.string(),
  message: z.string().nullable(),
});

const SourceSchema = z.object({
  id: z.string().openapi({ example: 'nvd' }),
  name: z.string(),
  publisher: z.string(),
  datasets: z.array(z.string()).openapi({ description: 'The ids in datasets that use this source.' }),
  licence: z.string(),
  terms_url: z.string().url(),
  notice: z.string().nullable().openapi({ description: 'Text the source asks you to show when you republish its data. null: none required.' }),
  in_api: z.boolean().openapi({ description: 'false: used on whatcyber.com only, not served by the API.' }),
}).openapi('DataSource');

const StatusResponse = z.object({
  status: z.enum(['ok', 'degraded']).openapi({ description: 'degraded when any dataset is degraded.' }),
  api_version: z.string().openapi({ example: 'v1' }),
  time: z.string().datetime(),
  datasets: z.array(DatasetSchema),
  sources: z.array(SourceSchema).openapi({ description: 'Where the data comes from, its licence, and the notice to show if you republish it. See https://www.whatcyber.com/docs/data-sources.' }),
}).openapi('Status');

const statusRoute = createRoute({
  method: 'get', path: '/status', tags: ['Meta'], summary: 'Check how fresh each dataset is',
  description: 'No API key needed. For each dataset: when it was last refreshed, how many records it has, and whether it is ok or degraded. Cached for 15 minutes.',
  security: [],
  responses: { 200: json(StatusResponse, 'Dataset freshness') },
});

// Long enough for the database to sleep between reads (it is billed while awake), so an uptime
// monitor polling this every minute does not keep it running. The data changes a few times a day.
const CACHE_SECONDS = 15 * 60;
const CACHE_MS = CACHE_SECONDS * 1000;
let cached: { at: number; datasets: DatasetReport[] } | null = null;
export function resetStatusCache() { cached = null; }

export function registerMetaRoutes(v1: OpenAPIHono<ApiEnv>) {
  v1.openapi(meRoute, async c => {
    const identity = c.get('admin');
    if (identity?.via !== 'key' || !identity.keyId) {
      return c.json(errorBody(c, 'key_required', 'GET /me describes an API key. Call it with your key, not a session token.'), 403) as any;
    }
    c.header('Cache-Control', 'no-store');
    const db = getDb();
    const today = utcDay(Date.now());
    const [keyRows, limits, usageRows] = await Promise.all([
      db.execute(sql`SELECT key_id, name, scopes, created_at, expires_at FROM api_keys WHERE key_id = ${identity.keyId}`),
      quotaFor(db, identity.userId),
      db.execute(sql`
        SELECT coalesce(sum(requests), 0)::int AS requests,
               coalesce(sum(requests) FILTER (WHERE status_group IN ('4xx', '5xx')), 0)::int AS errors,
               coalesce(sum(requests) FILTER (WHERE status_group = '429'), 0)::int AS rate_limited
        FROM api_usage_daily WHERE key_id = ${identity.keyId} AND day = ${today}::date`),
    ]);
    const key = keyRows.rows[0] as { key_id: string; name: string; scopes: any; created_at: string; expires_at: string | null };
    const usage = (usageRows.rows[0] ?? {}) as { requests?: number; errors?: number; rate_limited?: number };
    return c.json({
      key: {
        key_id: key.key_id,
        name: key.name,
        scopes: key.scopes ?? [],
        created_at: new Date(key.created_at).toISOString(),
        expires_at: key.expires_at ? new Date(key.expires_at).toISOString() : null,
      },
      plan: { ...PLAN },
      limits,
      usage_today: { date: today, requests: Number(usage.requests ?? 0), errors: Number(usage.errors ?? 0), rate_limited: Number(usage.rate_limited ?? 0) },
    }, 200);
  });

  v1.openapi(statusRoute, async c => {
    const now = Date.now();
    if (!cached || now - cached.at > CACHE_MS) cached = { at: now, datasets: await datasetReports(getDb(), now) };
    c.header('Cache-Control', `public, max-age=60, s-maxage=${CACHE_SECONDS}`);
    return c.json({ status: overallStatus(cached.datasets), api_version: 'v1', time: new Date(cached.at).toISOString(), datasets: cached.datasets, sources: DATA_SOURCES }, 200);
  });
}
