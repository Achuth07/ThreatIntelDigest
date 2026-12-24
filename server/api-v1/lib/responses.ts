import { z } from '@hono/zod-openapi';
import type { Context } from 'hono';
import { decodeCursor, encodeCursor, filterKey } from './cursor.js';


// Shared v1 response shapes (WHA-39). Every endpoint returns lists, errors and pages this way;
// once published these shapes are hard to change, so new routes must reuse these helpers.

export type ErrorCode =
  | 'invalid_token' | 'insufficient_scope' | 'forbidden' | 'not_found' | 'validation_error'
  | 'rate_limited' | 'quota_exceeded' | 'internal_error' | 'unavailable'
  | 'session_required' | 'key_required' | 'key_limit' | 'channel_limit' | 'verification_required' | 'terms_required' | 'cursor_expired'
  | 'mfa_required' | 'mfa_invalid' | 'mfa_reused' | 'mfa_rate_limited';

// Errors: { error: { code, message, details? }, request_id }. Never a stack trace or SQL.
export function errorBody(c: Context<any>, code: ErrorCode, message: string, details?: Record<string, unknown>) {
  return { error: { code, message, ...(details ? { details } : {}) }, request_id: c.get('requestId') as string };
}

export const ErrorSchema = z.object({
  error: z.object({ code: z.string(), message: z.string(), details: z.record(z.unknown()).optional() }),
  request_id: z.string(),
}).openapi('Error');

// --- Pagination: ?page=1&page_size=20 ------------------------------------------------------

export const DEFAULT_PAGE_SIZE = 20;
export const MAX_PAGE_SIZE = 100;
// OFFSET paging gets slower the deeper it goes. Past this many rows, narrow the filters;
// incremental sync with cursors arrives with WHA-67.
export const MAX_OFFSET = 10_000;

// Values above the maximum are an error, not a silent clamp, so callers notice.
export const PageQuery = z.object({
  page: z.coerce.number().int().min(1).default(1).openapi({ example: 1 }),
  page_size: z.coerce.number().int().min(1).max(MAX_PAGE_SIZE).default(DEFAULT_PAGE_SIZE).openapi({ example: DEFAULT_PAGE_SIZE }),
});

export interface PageParams { page: number; page_size: number }

export function offsetOf({ page, page_size }: PageParams): number {
  return (page - 1) * page_size;
}

export function pageTooDeep(params: PageParams): boolean {
  return offsetOf(params) + params.page_size > MAX_OFFSET;
}

// The URL the client used, including the public host and scheme behind Vercel's proxy.
export function publicUrl(c: Context<any>): URL {
  const url = new URL(c.req.url);
  const host = c.req.header('x-forwarded-host') || c.req.header('host');
  const proto = c.req.header('x-forwarded-proto');
  if (host) url.host = host;
  if (proto) url.protocol = `${proto.split(',')[0].trim()}:`;
  return url;
}

// Only the route's own parameters go into links. Vercel's api.whatcyber.com rewrite adds a host=
// parameter to the request, and anything else a client sends that the route ignores stays out too.
function pageLink(c: Context<any>, page: number, allowed: ReadonlySet<string>): string {
  const url = publicUrl(c);
  for (const key of [...url.searchParams.keys()]) if (!allowed.has(key)) url.searchParams.delete(key);
  url.searchParams.set('page', String(page));
  return url.toString();
}

// List envelope: { count, next, previous, results }, the same shape as OpenCVE so moving over is
// easy. next and previous are absolute URLs that keep the route's other query parameters, given in
// queryParams (usually Object.keys of the route's query schema).
// count_estimated is true when count comes from the planner instead of an exact count.
export function listEnvelope<T>(c: Context<any>, params: PageParams, queryParams: readonly string[], count: number, results: T[], countEstimated = false) {
  const allowed = new Set(queryParams);
  const hasNext = offsetOf(params) + results.length < count && results.length === params.page_size && offsetOf(params) + params.page_size < MAX_OFFSET;
  return {
    count,
    ...(countEstimated ? { count_estimated: true } : {}),
    next: hasNext ? pageLink(c, params.page + 1, allowed) : null,
    previous: params.page > 1 ? pageLink(c, params.page - 1, allowed) : null,
    results,
  };
}

export function listSchema<T extends z.ZodTypeAny>(item: T, name: string) {
  return z.object({
    count: z.number().int(),
    count_estimated: z.boolean().optional().openapi({ description: 'Present and true when count is an estimate.' }),
    next: z.string().url().nullable(),
    previous: z.string().url().nullable(),
    next_cursor: z.string().nullable().optional().openapi({ description: 'Only when paging with cursor: send it as cursor for the next page; null at the end.' }),
    results: z.array(item),
  }).openapi(name);
}

// Turns a zod failure into a validation_error body that names each bad field.
export function validationDetails(issues: z.ZodIssue[]) {
  return { fields: issues.map(issue => ({ field: issue.path.join('.') || 'request', message: issue.message })) };
}

export const toIso = (value: unknown): string | null => (value ? new Date(value as string).toISOString() : null);

// Decimal columns come back from Postgres as strings; the API returns numbers.
export const toNumber = (value: unknown): number | null => (value === null || value === undefined || value === '' ? null : Number(value));

// --- Route definition helpers --------------------------------------------------------------

export const jsonContent = <T extends z.ZodTypeAny>(schema: T, description: string) => ({ description, content: { 'application/json': { schema } } });

export const authErrors = (scope: string) => ({
  401: jsonContent(ErrorSchema, 'Missing or invalid API key'),
  403: jsonContent(ErrorSchema, `The key lacks ${scope}`),
  429: jsonContent(ErrorSchema, 'Rate limit reached'),
});

export const isoDate = z.string().refine(value => !Number.isNaN(Date.parse(value)), 'Use an ISO 8601 date, e.g. 2026-01-31 or 2026-01-31T12:00:00Z');
export const queryBool = z.enum(['true', 'false']).transform(value => value === 'true');

// Escapes % and _ so user text matches literally inside ILIKE patterns.
export const likeContains = (value: string) => `%${value.replace(/[\\%_]/g, ch => `\\${ch}`)}%`;

// Splits a comma-separated filter and checks each value against the allowed list.
export function csvValues<T extends string>(value: string, allowed: readonly T[]): { values: T[] } | { bad: string } {
  const values = value.toLowerCase().split(',').map(s => s.trim()).filter(Boolean);
  const bad = values.find(v => !(allowed as readonly string[]).includes(v));
  return bad !== undefined ? { bad } : { values: values as T[] };
}

// --- Cursor walks (WHA-67) -------------------------------------------------------------------
// Lists that take cursor=start (then next_cursor) return every row once, in a stable key order,
// past the page-depth limit. The cursor is signed and tied to the filters it was made with.


export const CURSOR_PARAM_DESCRIPTION = 'Walk every result in a stable order: send cursor=start, then next_cursor from each page. page and sort are ignored. Use it past the page limit or to copy a whole list; /changes then gives what changed afterwards.';

export function readWalkCursor(cursor: string, kind: string, query: Record<string, unknown>): { after: string | null; fk: string } | { error: string } {
  const fk = filterKey(query, ['cursor', 'page', 'page_size', 'sort']);
  if (cursor === 'start') return { after: null, fk };
  const payload = decodeCursor(cursor);
  if (!payload || payload.k !== kind || typeof payload.a !== 'string') return { error: 'This cursor is not valid. Start with cursor=start and then use next_cursor exactly as returned.' };
  if (payload.f !== fk) return { error: 'Send the same filters as the request that returned this cursor.' };
  return { after: payload.a, fk };
}

// The envelope for a cursor walk. rows holds up to page_size + 1 items; the extra one only says
// whether another page exists.
export function walkEnvelope<T>(c: Context<any>, kind: string, fk: string, pageSize: number, linkParams: readonly string[], count: number, rows: T[], keyOf: (row: T) => string, countEstimated = false) {
  const page = rows.slice(0, pageSize);
  const nextCursor = rows.length > pageSize ? encodeCursor({ k: kind, a: keyOf(page[page.length - 1]), f: fk }) : null;
  let next: string | null = null;
  if (nextCursor) {
    const url = publicUrl(c);
    const allowed = new Set(linkParams);
    for (const key of [...url.searchParams.keys()]) if (!allowed.has(key) || key === 'page') url.searchParams.delete(key);
    url.searchParams.set('cursor', nextCursor);
    next = url.toString();
  }
  return { count, ...(countEstimated ? { count_estimated: true } : {}), next, previous: null, next_cursor: nextCursor, results: page };
}

