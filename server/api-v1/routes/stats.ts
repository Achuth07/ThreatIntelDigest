import { createRoute, z, type OpenAPIHono } from '@hono/zod-openapi';
import { getDb } from '../../db.js';
import { requireScope } from '../lib/scopes.js';
import {
  ErrorSchema, PageQuery, authErrors, errorBody, jsonContent, listEnvelope, offsetOf, validationDetails,
} from '../lib/responses.js';
import {
  MAX_STATS_DAYS, getIndustryStats, getMalwareDaily, getMalwareFamilies, getTopCwes, type MalwareFamily,
} from '../../services/stats.js';
import type { ApiEnv } from '../app.js';

// Statistics and malware routes (WHA-64), scope stats:read:
//   /stats/top-cwes, /stats/industries, /malware/families, /malware/daily
// They call the same functions as the dashboard's /api/stats/* handlers (server/services/stats.ts),
// so the numbers match. Results are cached in the server process and sent with
// Cache-Control: private, max-age=600. /api/map-data is left out: it reads an R2 file with no
// stable schema.

const SCOPE = 'stats:read';
const SOURCE = { name: 'MalwareBazaar', provider: 'abuse.ch', url: 'https://bazaar.abuse.ch/' } as const;

const SourceSchema = z.object({
  name: z.string().openapi({ example: SOURCE.name }),
  provider: z.string().openapi({ example: SOURCE.provider }),
  url: z.string().url().openapi({ example: SOURCE.url }),
}).openapi('MalwareSource', { description: 'Where the malware sample counts come from. Credit it when you republish them.' });

const CweStatSchema = z.object({
  cwe_id: z.string().openapi({ example: 'CWE-79' }),
  name: z.string(),
  cve_count: z.number().int(),
  kev_count: z.number().int().openapi({ description: 'How many of those CVEs are in the CISA KEV catalog.' }),
  kev_ratio: z.number().openapi({ description: 'kev_count divided by cve_count.' }),
}).openapi('CweStat');

const IndustrySchema = z.object({
  name: z.string().openapi({ example: 'Healthcare' }),
  articles: z.number().int().openapi({ description: 'Articles that name this industry as a target.' }),
}).openapi('IndustryStat');

const MalwareFamilySchema = z.object({
  family: z.string().openapi({ example: 'AgentTesla' }),
  type: z.string().nullable().openapi({ example: 'Malware' }),
  total_samples: z.number().int(),
  first_seen: z.string().openapi({ description: 'First day with samples (UTC), YYYY-MM-DD.', example: '2020-02-13' }),
  last_seen: z.string().openapi({ description: 'Last day with samples (UTC), YYYY-MM-DD.', example: '2026-12-19' }),
}).openapi('MalwareFamily');

const MalwareDaySchema = z.object({
  date: z.string().openapi({ example: '2026-12-19' }),
  samples: z.number().int(),
}).openapi('MalwareDay');

const FamilyListSchema = z.object({
  count: z.number().int(),
  next: z.string().url().nullable(),
  previous: z.string().url().nullable(),
  results: z.array(MalwareFamilySchema),
  source: SourceSchema,
}).openapi('MalwareFamilyList');

const DailySchema = z.object({
  family: z.string().nullable().openapi({ description: 'The family asked for, or null for all families together.' }),
  type: z.string().nullable(),
  from: z.string().openapi({ example: '2026-11-21' }),
  to: z.string().openapi({ example: '2026-12-20' }),
  results: z.array(MalwareDaySchema).openapi({ description: 'One row per day with samples, oldest first. Days with none are left out.' }),
  source: SourceSchema,
}).openapi('MalwareDaily');

const dateOnly = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use a date as YYYY-MM-DD').refine(v => { const t = Date.parse(`${v}T00:00:00Z`); return !Number.isNaN(t) && new Date(t).toISOString().slice(0, 10) === v; }, 'Not a real date');

const FAMILY_SORTS = ['-total_samples', 'family', '-family', '-last_seen', '-first_seen'] as const;
const FamiliesQuery = PageQuery.extend({
  search: z.string().trim().min(1).max(100).optional().openapi({ description: 'Part of the family name, case-insensitive.' }),
  type: z.string().trim().min(1).max(50).optional().openapi({ description: 'Malware type, case-insensitive, e.g. Malware.' }),
  sort: z.enum(FAMILY_SORTS).default('-total_samples').openapi({ description: '-total_samples (most first), family (A to Z), -family, -last_seen or -first_seen.' }),
});
const FAMILIES_PARAMS = Object.keys(FamiliesQuery.shape);

const DailyQuery = z.object({
  family: z.string().trim().min(1).max(100).optional().openapi({ description: 'Family name, case-insensitive. Leave out for all families together.', example: 'AgentTesla' }),
  type: z.string().trim().min(1).max(50).optional().openapi({ description: 'Malware type, case-insensitive.' }),
  from: dateOnly.optional().openapi({ description: `First day, YYYY-MM-DD. Default: 29 days before to. At most ${MAX_STATS_DAYS} days between from and to.` }),
  to: dateOnly.optional().openapi({ description: 'Last day, YYYY-MM-DD. Default: today (UTC).' }),
});

const badRequest = jsonContent(ErrorSchema, 'Invalid parameters');

const routes = {
  topCwes: createRoute({
    method: 'get', path: '/stats/top-cwes', tags: ['Statistics'], summary: 'Top 25 weaknesses by CVE count',
    description: 'The 25 CWE weaknesses with the most CVEs, with how many of those are in CISA KEV. The same list as the dashboard. NVD placeholders and MITRE groupings are left out. Counts refresh hourly.',
    middleware: [requireScope(SCOPE)] as const,
    responses: { 200: jsonContent(z.object({ results: z.array(CweStatSchema) }).openapi('TopCwes'), 'The top 25'), ...authErrors(SCOPE) },
  }),
  industries: createRoute({
    method: 'get', path: '/stats/industries', tags: ['Statistics'], summary: 'Most targeted industries',
    description: 'The 10 industries named most often as targets in the news articles we collect. The same list as the dashboard.',
    middleware: [requireScope(SCOPE)] as const,
    responses: { 200: jsonContent(z.object({ results: z.array(IndustrySchema) }).openapi('Industries'), 'The top 10'), ...authErrors(SCOPE) },
  }),
  families: createRoute({
    method: 'get', path: '/malware/families', tags: ['Malware'], summary: 'List malware families',
    description: 'Malware families seen in MalwareBazaar (abuse.ch) with total samples and the first and last day each was seen. Data is refreshed daily.',
    middleware: [requireScope(SCOPE)] as const, request: { query: FamiliesQuery },
    responses: { 200: jsonContent(FamilyListSchema, 'A page of families'), 400: badRequest, ...authErrors(SCOPE) },
  }),
  daily: createRoute({
    method: 'get', path: '/malware/daily', tags: ['Malware'], summary: 'Malware samples per day',
    description: `Samples per day for one family, or for all families together, between from and to (at most ${MAX_STATS_DAYS} days). Source: MalwareBazaar (abuse.ch).`,
    middleware: [requireScope(SCOPE)] as const, request: { query: DailyQuery },
    responses: { 200: jsonContent(DailySchema, 'Daily sample counts'), 400: badRequest, ...authErrors(SCOPE) },
  }),
};

const invalidQuery = (result: any, c: any) => {
  if (!result.success) return c.json(errorBody(c, 'validation_error', 'Some parameters are not valid.', validationDetails(result.error.issues)), 400) as any;
};
const bad = (c: any, field: string, message: string) => c.json(errorBody(c, 'validation_error', 'Some parameters are not valid.', { fields: [{ field, message }] }), 400);

const DAY_MS = 86_400_000;
const dayStamp = (ms: number) => new Date(ms).toISOString().slice(0, 10);

function sortFamilies(rows: MalwareFamily[], sort: (typeof FAMILY_SORTS)[number]): MalwareFamily[] {
  const byName = (a: MalwareFamily, b: MalwareFamily) => a.family.toLowerCase().localeCompare(b.family.toLowerCase());
  const sorted = [...rows];
  switch (sort) {
    case 'family': return sorted.sort(byName);
    case '-family': return sorted.sort((a, b) => byName(b, a));
    case '-last_seen': return sorted.sort((a, b) => b.lastSeen.localeCompare(a.lastSeen) || byName(a, b));
    case '-first_seen': return sorted.sort((a, b) => b.firstSeen.localeCompare(a.firstSeen) || byName(a, b));
    default: return sorted.sort((a, b) => b.totalSamples - a.totalSamples || byName(a, b));
  }
}

export function registerStatsRoutes(v1: OpenAPIHono<ApiEnv>) {
  v1.openapi(routes.topCwes, async c => {
    const rows = await getTopCwes(getDb() as any);
    c.header('Cache-Control', 'private, max-age=600');
    return c.json({ results: rows.map(r => ({ cwe_id: r.cweId, name: r.name, cve_count: r.cveCount, kev_count: r.kevCount, kev_ratio: r.kevToCveRatio })) }, 200);
  });

  v1.openapi(routes.industries, async c => {
    const rows = await getIndustryStats(getDb() as any);
    c.header('Cache-Control', 'private, max-age=600');
    return c.json({ results: rows.map(r => ({ name: r.name, articles: r.value })) }, 200);
  });

  v1.openapi(routes.families, async c => {
    const q = c.req.valid('query');
    let rows = await getMalwareFamilies(getDb() as any);
    if (q.search) { const needle = q.search.toLowerCase(); rows = rows.filter(r => r.family.toLowerCase().includes(needle)); }
    if (q.type) { const type = q.type.toLowerCase(); rows = rows.filter(r => r.type?.toLowerCase() === type); }
    rows = sortFamilies(rows, q.sort);
    const page = rows.slice(offsetOf(q), offsetOf(q) + q.page_size)
      .map(r => ({ family: r.family, type: r.type, total_samples: r.totalSamples, first_seen: r.firstSeen, last_seen: r.lastSeen }));
    c.header('Cache-Control', 'private, max-age=600');
    return c.json({ ...listEnvelope(c, q, FAMILIES_PARAMS, rows.length, page), source: SOURCE }, 200);
  }, invalidQuery);

  v1.openapi(routes.daily, async c => {
    const q = c.req.valid('query');
    const today = dayStamp(Date.now());
    const to = q.to ?? today;
    const from = q.from ?? dayStamp(Date.parse(`${to}T00:00:00Z`) - 29 * DAY_MS);
    if (from > to) return bad(c, 'from', 'from must not be after to') as any;
    const days = (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS + 1;
    if (days > MAX_STATS_DAYS) return bad(c, 'from', `At most ${MAX_STATS_DAYS} days between from and to (this range is ${days}).`) as any;
    const rows = await getMalwareDaily(getDb() as any, { family: q.family, type: q.type, from, to });
    c.header('Cache-Control', 'private, max-age=600');
    return c.json({ family: q.family ?? null, type: q.type ?? null, from, to, results: rows, source: SOURCE }, 200);
  }, invalidQuery);
}
