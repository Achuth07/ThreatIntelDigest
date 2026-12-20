import { createRoute, z, type OpenAPIHono } from '@hono/zod-openapi';
import { sql, type SQL } from 'drizzle-orm';
import { getDb } from '../../db.js';
import { requireScope } from '../lib/scopes.js';
import {
  ErrorSchema, PageQuery, authErrors, errorBody, jsonContent, listEnvelope, listSchema, offsetOf, pageTooDeep,
  validationDetails, MAX_OFFSET,
} from '../lib/responses.js';
import { normalizeCweId } from '../lib/cwe.js';
import { CveListItemSchema } from '../serializers/cve.js';
import { WeaknessSchema, serializeWeakness } from '../serializers/catalog.js';
import { ListQuery as CveListQuery, listCves } from './cves.js';
import type { ApiEnv } from '../app.js';

// The CWE catalog (WHA-60), on OpenCVE's paths: /weaknesses, /weaknesses/{cwe_id},
// /weaknesses/{cwe_id}/cves. Scope: catalog:read. The catalog is cwe_categories (MITRE's full CWE
// list, scripts/ingest_cwe_catalog.ts); counts come from the cwe_cve_counts rollup (migration 022),
// refreshed after each hourly sync, never from a live COUNT. /cves runs the GET /v1/cves query
// with the cwe taken from the path, so it uses the GIN index on vulnerabilities.weaknesses.

const SCOPE = 'catalog:read';
const SORTS = ['id', '-id', 'name', '-cve_count', '-kev_count'] as const;

const WeaknessQuery = PageQuery.extend({
  search: z.string().trim().min(1).max(100).optional().openapi({ description: 'A CWE id (CWE-79 or 79) or words in the name, case-insensitive.' }),
  kind: z.enum(['weakness', 'grouping', 'nvd']).optional().openapi({ description: 'Only MITRE weaknesses, only groupings (what MITRE called categories before CWE 5), or only the NVD placeholders.' }),
  sort: z.enum(SORTS).default('id').openapi({ description: 'id (CWE-1 first), -id, name (A to Z), -cve_count or -kev_count.' }),
});
const WEAKNESS_PARAMS = Object.keys(WeaknessQuery.shape);

const WeaknessCvesQuery = CveListQuery.omit({ cwe: true });
const WEAKNESS_CVES_PARAMS = Object.keys(WeaknessCvesQuery.shape);

const weaknessParam = z.object({ cwe_id: z.string().openapi({ description: 'CWE-79, cwe-79, 79, NVD-CWE-noinfo or NVD-CWE-Other.', example: 'CWE-79' }) });
const notFound = jsonContent(ErrorSchema, 'Unknown weakness');
const badRequest400 = jsonContent(ErrorSchema, 'Invalid parameters');

const routes = {
  weaknesses: createRoute({
    method: 'get', path: '/weaknesses', tags: ['Weaknesses'], summary: 'List weaknesses',
    middleware: [requireScope(SCOPE)] as const, request: { query: WeaknessQuery },
    responses: { 200: jsonContent(listSchema(WeaknessSchema, 'WeaknessList'), 'A page of weaknesses'), 400: badRequest400, ...authErrors(SCOPE) },
  }),
  weakness: createRoute({
    method: 'get', path: '/weaknesses/{cwe_id}', tags: ['Weaknesses'], summary: 'Get one weakness',
    middleware: [requireScope(SCOPE)] as const, request: { params: weaknessParam },
    responses: { 200: jsonContent(WeaknessSchema, 'The weakness'), 404: notFound, ...authErrors(SCOPE) },
  }),
  weaknessCves: createRoute({
    method: 'get', path: '/weaknesses/{cwe_id}/cves', tags: ['Weaknesses'], summary: "List a weakness's CVEs",
    middleware: [requireScope(SCOPE)] as const, request: { params: weaknessParam, query: WeaknessCvesQuery },
    responses: { 200: jsonContent(listSchema(CveListItemSchema, 'WeaknessCveList'), 'A page of CVEs, as GET /cves returns them'), 400: badRequest400, 404: notFound, ...authErrors(SCOPE) },
  }),
};

const COLUMNS = sql`c.id, c.name, c.description, c.kind, c.abstraction, c.status, c.parents, n.cve_count, n.kev_count, s.id AS hub_id`;
const FROM = sql`cwe_categories c LEFT JOIN cwe_cve_counts n ON n.cwe_id = c.id LEFT JOIN cwe_stats s ON s.id = c.id`;

// CWE-2 before CWE-10; the NVD placeholders last.
const NUMERIC_ID = sql`CASE WHEN c.id ~ '^CWE-[0-9]+$' THEN substr(c.id, 5)::int END`;

function orderBy(sort: (typeof SORTS)[number]): SQL {
  switch (sort) {
    case '-id': return sql`${NUMERIC_ID} DESC NULLS LAST, lower(c.id) DESC`;
    case 'name': return sql`lower(c.name), lower(c.id)`;
    case '-cve_count': return sql`COALESCE(n.cve_count, 0) DESC, ${NUMERIC_ID} NULLS LAST, lower(c.id)`;
    case '-kev_count': return sql`COALESCE(n.kev_count, 0) DESC, COALESCE(n.cve_count, 0) DESC, ${NUMERIC_ID} NULLS LAST, lower(c.id)`;
    default: return sql`${NUMERIC_ID} NULLS LAST, lower(c.id)`;
  }
}

// A name is matched anywhere in the text, with % and _ taken literally. An id-shaped search also
// finds that exact id, so "79" and "CWE-79" both reach CWE-79.
function filters(q: { search?: string; kind?: string }): SQL {
  const parts: SQL[] = [];
  if (q.search) {
    const pattern = `%${q.search.toLowerCase().replace(/[\\%_]/g, ch => `\\${ch}`)}%`;
    const id = normalizeCweId(q.search);
    parts.push(id ? sql`(c.id = ${id} OR lower(c.name) LIKE ${pattern})` : sql`lower(c.name) LIKE ${pattern}`);
  }
  if (q.kind) parts.push(sql`c.kind = ${q.kind}`);
  return parts.length ? sql`WHERE ${sql.join(parts, sql` AND `)}` : sql``;
}

async function findWeakness(db: any, raw: string) {
  const id = normalizeCweId(raw);
  if (!id) return null;
  const { rows } = await db.execute(sql`SELECT ${COLUMNS} FROM ${FROM} WHERE c.id = ${id}`);
  return rows[0] ?? null;
}

const invalidQuery = (result: any, c: any) => {
  if (!result.success) return c.json(errorBody(c, 'validation_error', 'Some parameters are not valid.', validationDetails(result.error.issues)), 400) as any;
};
const tooDeep = (c: any) => c.json(errorBody(c, 'validation_error', `Pages can reach the first ${MAX_OFFSET.toLocaleString('en')} results. Narrow the search to see more.`, { fields: [{ field: 'page', message: 'Too deep' }] }), 400);
const unknownWeakness = (c: any, id: string) => c.json(errorBody(c, 'not_found', `No weakness "${id}". Use a CWE id such as CWE-79; search with GET /weaknesses?search=.`), 404);

export function registerWeaknessRoutes(v1: OpenAPIHono<ApiEnv>) {
  v1.openapi(routes.weaknesses, async c => {
    const q = c.req.valid('query');
    if (pageTooDeep(q)) return tooDeep(c) as any;
    const where = filters(q);
    const db = getDb();
    const [{ rows }, { rows: counted }] = await Promise.all([
      db.execute(sql`SELECT ${COLUMNS} FROM ${FROM} ${where} ORDER BY ${orderBy(q.sort)} LIMIT ${q.page_size} OFFSET ${offsetOf(q)}`),
      // The catalog holds about a thousand rows, so counting them is cheap.
      db.execute(sql`SELECT count(*)::int AS n FROM cwe_categories c ${where}`),
    ]);
    c.header('Cache-Control', 'private, max-age=600');
    return c.json(listEnvelope(c, q, WEAKNESS_PARAMS, Number(counted[0].n), rows.map(serializeWeakness)), 200);
  }, invalidQuery);

  v1.openapi(routes.weakness, async c => {
    const { cwe_id } = c.req.valid('param');
    const row = await findWeakness(getDb(), cwe_id);
    if (!row) return unknownWeakness(c, cwe_id) as any;
    c.header('Cache-Control', 'private, max-age=600');
    return c.json(serializeWeakness(row), 200);
  });

  v1.openapi(routes.weaknessCves, async c => {
    const { cwe_id } = c.req.valid('param');
    const row = await findWeakness(getDb(), cwe_id);
    if (!row) return unknownWeakness(c, cwe_id) as any;
    return listCves(c, { ...c.req.valid('query'), cwe: row.id }, WEAKNESS_CVES_PARAMS) as any;
  }, invalidQuery);
}
