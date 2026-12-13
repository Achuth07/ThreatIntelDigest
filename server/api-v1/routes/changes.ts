import { createRoute, z, type OpenAPIHono } from '@hono/zod-openapi';
import { sql, type SQL } from 'drizzle-orm';
import { getDb } from '../../db.js';
import { CHANGE_EVENT_RETENTION_DAYS, type ChangeType } from '../../services/cve-change-events.js';
import { requireScope } from '../lib/scopes.js';
import { decodeCursor, encodeCursor, filterKey } from '../lib/cursor.js';
import { ErrorSchema, authErrors, csvValues, errorBody, isoDate, jsonContent, publicUrl, toIso, validationDetails } from '../lib/responses.js';
import type { ApiEnv } from '../app.js';

// GET /v1/changes (WHA-67): every change to every CVE, in the order WhatCyber recorded it, for
// tools that mirror the data. Scope: catalog:read.
//
// Paging is by (recorded_at, id) with a signed cursor. created_at is when the change happened at
// the source, but the sync often stores events hours later, so a cursor on created_at would skip
// late arrivals. Events from the last SETTLE_SECONDS are held back so that a write still being
// committed cannot land behind a cursor already handed out. Together these give every event
// exactly once to a client that keeps following next_cursor.

export const SETTLE_SECONDS = 120;
export const MAX_CHANGES_PAGE = 500;
const SCOPE = 'catalog:read';
const CHANGE_TYPES: readonly ChangeType[] = ['new_cve', 'cvss', 'description', 'references', 'weaknesses', 'products', 'ssvc', 'kev_added', 'kev_updated', 'rejected', 'epss_jump'];
const CVE_ID = /^CVE-\d{4}-\d{4,}$/i;

const ChangesQuery = z.object({
  cursor: z.string().max(500).optional().openapi({ description: 'next_cursor from the previous page. Send the same filters with it.' }),
  since: isoDate.optional().openapi({ description: 'First page only: changes that happened on or after this time. Ignored with a cursor.' }),
  change_type: z.string().optional().openapi({ description: `One or more of ${CHANGE_TYPES.join(', ')}, comma-separated.` }),
  cve: z.string().trim().regex(CVE_ID, 'Use a CVE id such as CVE-2024-3400').optional(),
  page_size: z.coerce.number().int().min(1).max(MAX_CHANGES_PAGE).default(100),
});
const FILTER_EXCLUDE = ['cursor', 'since', 'page_size'];

export const ChangeEventSchema = z.object({
  id: z.string().openapi({ description: "NVD's change id, or epss-<date>-<CVE> for EPSS moves." }),
  cve_id: z.string(),
  event: z.string().openapi({ example: 'CVE Modified' }),
  change_types: z.array(z.string()).openapi({ description: `Simplified kinds of change: ${CHANGE_TYPES.join(', ')}.` }),
  nvd_types: z.array(z.string()).openapi({ description: 'What changed, as NVD names it, e.g. CVSS V3.1, Reference.' }),
  changed_at: z.string().datetime().openapi({ description: 'When the change happened at the source.' }),
  recorded_at: z.string().datetime().openapi({ description: 'When WhatCyber recorded it. Pages follow this order.' }),
  links: z.object({ cve: z.string() }),
}).openapi('ChangeEvent');

const ChangesPage = z.object({
  results: z.array(ChangeEventSchema),
  has_more: z.boolean().openapi({ description: 'true: fetch next straight away. false: you are up to date; poll next_cursor later.' }),
  next_cursor: z.string().openapi({ description: 'Store this and send it as cursor next time, even when has_more is false.' }),
  next: z.string().url().openapi({ description: 'The next request, with cursor and filters filled in.' }),
}).openapi('ChangesPage');

const changesRoute = createRoute({
  method: 'get', path: '/changes', tags: ['Sync'], summary: 'Changes to CVEs since a cursor',
  description: `Mirror WhatCyber's CVE data: start with since=<time> (or nothing for the last ${CHANGE_EVENT_RETENTION_DAYS} days), then keep sending next_cursor. Every change arrives exactly once, in the order it was recorded, including KEV additions and EPSS jumps. Changes appear about ${SETTLE_SECONDS / 60} minutes after they are recorded. Cursors older than ${CHANGE_EVENT_RETENTION_DAYS} days expire; start again from /cves then.`,
  middleware: [requireScope(SCOPE)] as const,
  request: { query: ChangesQuery },
  responses: { 200: jsonContent(ChangesPage, 'A page of changes'), 400: jsonContent(ErrorSchema, 'Invalid parameters or cursor'), ...authErrors(SCOPE) },
});

const API = 'https://api.whatcyber.com/v1';

function serializeChange(row: any): z.infer<typeof ChangeEventSchema> {
  return {
    id: row.id,
    cve_id: row.cve_id,
    event: row.event_name,
    change_types: row.change_types ?? [],
    nvd_types: row.types ?? [],
    changed_at: toIso(row.created_at)!,
    recorded_at: toIso(row.recorded_at)!,
    links: { cve: `${API}/cves/${row.cve_id}` },
  };
}

const badRequest = (c: any, code: 'validation_error' | 'cursor_expired', message: string, field: string) =>
  c.json(errorBody(c, code, message, { fields: [{ field, message }] }), 400);

export function registerChangeRoutes(v1: OpenAPIHono<ApiEnv>) {
  v1.openapi(changesRoute, async c => {
    const q = c.req.valid('query');
    const fk = filterKey(q, FILTER_EXCLUDE);
    const where: SQL[] = [sql`e.recorded_at <= now() - make_interval(secs => ${SETTLE_SECONDS})`];

    let types: ChangeType[] | null = null;
    if (q.change_type) {
      const parsed = csvValues(q.change_type, CHANGE_TYPES);
      if ('bad' in parsed) return badRequest(c, 'validation_error', `Unknown change_type "${parsed.bad}". Use ${CHANGE_TYPES.join(', ')}.`, 'change_type') as any;
      types = parsed.values;
      where.push(sql`e.change_types && ${`{${types.join(',')}}`}::text[]`);
    }
    if (q.cve) where.push(sql`e.cve_id = ${q.cve.toUpperCase()}`);

    let after: { r: string; i: string } | null = null;
    if (q.cursor) {
      const payload = decodeCursor(q.cursor);
      if (!payload || typeof payload.r !== 'string' || typeof payload.i !== 'string' || payload.k !== 'changes') {
        return badRequest(c, 'validation_error', 'This cursor is not valid. Use next_cursor exactly as it was returned.', 'cursor') as any;
      }
      if (payload.f !== fk) return badRequest(c, 'validation_error', 'Send the same change_type and cve filters as the request that returned this cursor.', 'cursor') as any;
      if (Date.parse(payload.r) < Date.now() - CHANGE_EVENT_RETENTION_DAYS * 86_400_000) {
        return badRequest(c, 'cursor_expired', `This cursor is older than the ${CHANGE_EVENT_RETENTION_DAYS}-day change window, so some changes are gone. Reload what you need from /cves, then start again with since.`, 'cursor') as any;
      }
      after = { r: payload.r, i: payload.i };
      where.push(sql`(e.recorded_at, e.id) > (${after.r}::timestamptz, ${after.i})`);
    } else if (q.since) {
      where.push(sql`e.created_at >= ${new Date(q.since).toISOString()}::timestamptz`);
    }

    const db = getDb();
    const { rows } = await db.execute(sql`
      SELECT e.id, e.cve_id, e.event_name, e.types, e.change_types, e.created_at, e.recorded_at,
             to_char(e.recorded_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS recorded_key
      FROM cve_change_events e
      WHERE ${sql.join(where, sql` AND `)}
      ORDER BY e.recorded_at, e.id
      LIMIT ${q.page_size + 1}
    `);
    const hasMore = rows.length > q.page_size;
    const page = rows.slice(0, q.page_size);
    const last = page[page.length - 1];

    // Position after the last event returned. With nothing new, keep the caller's position; on a
    // first call that found nothing, start from the settled horizon so later changes still arrive.
    let position: { r: string; i: string };
    if (last) position = { r: String(last.recorded_key), i: String(last.id) };
    else if (after) position = after;
    else {
      const { rows: [h] } = await db.execute(sql`SELECT to_char((now() - make_interval(secs => ${SETTLE_SECONDS})) AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS horizon`);
      position = { r: String(h.horizon), i: '' };
    }
    const nextCursor = encodeCursor({ k: 'changes', r: position.r, i: position.i, f: fk });

    const next = publicUrl(c);
    for (const key of [...next.searchParams.keys()]) if (!['change_type', 'cve', 'page_size'].includes(key)) next.searchParams.delete(key);
    next.searchParams.set('cursor', nextCursor);

    c.header('Cache-Control', 'no-store');
    return c.json({ results: page.map(serializeChange), has_more: hasMore, next_cursor: nextCursor, next: next.toString() }, 200);
  }, (result, c) => {
    if (!result.success) return c.json(errorBody(c, 'validation_error', 'Some query parameters are not valid.', validationDetails(result.error.issues)), 400) as any;
  });
}
