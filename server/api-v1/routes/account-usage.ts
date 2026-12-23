import { createRoute, z, type OpenAPIHono } from '@hono/zod-openapi';
import { getDb } from '../../db.js';
import { ROUTE_GROUPS, quotaFor, usageForUser } from '../usage.js';
import { ErrorSchema, errorBody, validationDetails } from '../lib/responses.js';
import type { ApiEnv } from '../app.js';

// Usage for the signed-in user's keys (WHA-47), shown in Settings (WHA-72). Like the key routes,
// it needs the site's session token: an API key cannot read it.

const Counts = {
  requests: z.number().int(),
  errors: z.number().int().openapi({ description: '4xx and 5xx responses, not counting 429.' }),
  rate_limited: z.number().int().openapi({ description: '429 responses.' }),
};

const ApiUsage = z.object({
  days: z.array(z.object({ date: z.string().openapi({ example: '2026-12-13' }), ...Counts })).openapi({ description: 'One entry per UTC day, oldest first, including days with no requests.' }),
  totals: z.object(Counts),
  keys: z.array(z.object({ key_id: z.string(), name: z.string().nullable(), ...Counts })).openapi({ description: 'Keys used in the period, busiest first. name is null for a key that no longer exists.' }),
  routes: z.array(z.object({ route_group: z.enum([...ROUTE_GROUPS, 'other']), requests: z.number().int() })),
  quota: z.array(z.object({
    name: z.string().openapi({ example: 'day' }),
    limit: z.number().int(),
    window_seconds: z.number().int(),
    used: z.number().int(),
    remaining: z.number().int(),
    resets_at: z.string().datetime(),
  })).openapi({ description: 'Where the account stands against each rate limit now. Counts every request, including those not made with a key.' }),
}).openapi('ApiUsage');

const json = <T extends z.ZodTypeAny>(schema: T, description: string) => ({ description, content: { 'application/json': { schema } } });

const usageRoute = createRoute({
  method: 'get', path: '/account/api-usage', tags: ['Account'], summary: 'Your API usage',
  description: 'Requests made with your API keys per UTC day, per key and per endpoint group, and where you stand against your rate limits now. Usage is kept for 13 months.',
  request: { query: z.object({ days: z.coerce.number().int().min(1).max(90).default(30).openapi({ description: 'Days to include, ending today (UTC).', example: 30 }) }) },
  responses: {
    200: json(ApiUsage, 'Your usage'),
    400: json(ErrorSchema, 'Invalid days'),
    401: json(ErrorSchema, 'Not signed in'),
    403: json(ErrorSchema, 'Needs a session token, not an API key'),
  },
});

export function registerAccountUsageRoutes(v1: OpenAPIHono<ApiEnv>) {
  v1.openapi(usageRoute, async c => {
    const admin = c.get('admin');
    if (admin?.via !== 'session') {
      return c.json(errorBody(c, 'session_required', 'See usage in Settings while signed in. API keys cannot read usage.'), 403) as any;
    }
    c.header('Cache-Control', 'no-store');
    const db = getDb();
    const [usage, quota] = await Promise.all([usageForUser(db, admin.userId, c.req.valid('query').days), quotaFor(db, { userId: admin.userId })]);
    return c.json({ ...usage, quota }, 200);
  }, (result, c) => {
    if (!result.success) return c.json(errorBody(c, 'validation_error', 'days must be a whole number from 1 to 90.', validationDetails(result.error.issues)), 400);
  });
}
