import type { OpenAPIHono } from '@hono/zod-openapi';
import { EXAMPLES } from './examples.js';
import { IP_LIMITS, ADMIN_LIMITS } from './rate-limit.js';

// The published OpenAPI 3.1 document for v1 (WHA-70). Routes describe themselves through
// @hono/zod-openapi; this file adds what every route shares and the routes do not repeat:
// operation ids, the error responses that come from middleware (401, 429, 500, 503), rate-limit
// and request-id headers on every response, and real examples captured from production
// (server/api-v1/examples.ts). openapi/v1.json is a committed copy, so spec changes show up in PRs;
// tests fail if it is out of date (regenerate with npm run spec).

export const API_VERSION = '1.0.0';
export const DOCS_URL = 'https://whatcyber.com/docs';

// Stable names for SDK generators and Postman. Changing one is a breaking change for generated clients.
export const OPERATION_IDS: Record<string, string> = {
  'GET /ping': 'ping',
  'GET /me': 'getMe',
  'GET /status': 'getStatus',
  'GET /account/keys': 'listApiKeys',
  'POST /account/keys': 'createApiKey',
  'PATCH /account/keys/{id}': 'renameApiKey',
  'DELETE /account/keys/{id}': 'revokeApiKey',
  'GET /account/api-usage': 'getApiUsage',
  'GET /cves': 'listCves',
  'GET /cves/{id}': 'getCve',
  'GET /kev': 'listKev',
  'GET /kev/{cve_id}': 'getKevEntry',
  'GET /threat-actors': 'listThreatActors',
  'GET /threat-actors/{id}': 'getThreatActor',
  'GET /threat-actors/{id}/articles': 'listThreatActorArticles',
  'GET /threat-actors/{id}/techniques': 'listThreatActorTechniques',
  'GET /threat-actors/{id}/cves': 'listThreatActorCves',
  'GET /news': 'listNews',
  'GET /news/{id}': 'getNewsArticle',
  'GET /sources': 'listSources',
  'GET /vendors': 'listVendors',
  'GET /vendors/{name}': 'getVendor',
  'GET /vendors/{name}/cves': 'listVendorCves',
  'GET /vendors/{name}/products': 'listVendorProducts',
  'GET /vendors/{name}/products/{product}': 'getProduct',
  'GET /vendors/{name}/products/{product}/cves': 'listProductCves',
  'GET /weaknesses': 'listWeaknesses',
  'GET /weaknesses/{cwe_id}': 'getWeakness',
  'GET /weaknesses/{cwe_id}/cves': 'listWeaknessCves',
  'GET /stats/top-cwes': 'getTopCwes',
  'GET /stats/industries': 'getIndustries',
  'GET /malware/families': 'listMalwareFamilies',
  'GET /malware/daily': 'getMalwareDaily',
  'GET /changes': 'listChanges',
};

const TAGS = [
  { name: 'CVEs', description: 'Vulnerabilities from NVD and the CVE List, with CVSS, EPSS, KEV status, SSVC and affected products.' },
  { name: 'KEV', description: "CISA's Known Exploited Vulnerabilities catalog." },
  { name: 'Vendors and products', description: 'Vendors and products from CPE data, with CVE counts.' },
  { name: 'Weaknesses', description: 'The CWE catalog, with how many CVEs list each weakness.' },
  { name: 'Statistics', description: 'The same statistics the dashboard shows: top weaknesses and most targeted industries.' },
  { name: 'Malware', description: 'Malware families and daily sample counts from MalwareBazaar (abuse.ch).' },
  { name: 'Threat actors', description: 'MITRE ATT&CK groups with techniques, linked CVEs and news coverage.' },
  { name: 'News', description: 'Security news from curated sources, linked to CVEs and threat actors.' },
  { name: 'Sync', description: 'Keep a copy of the data up to date: walk a list once with cursor=start, then poll /changes.' },
  { name: 'Account', description: "Manage API keys. These routes take the site's sign-in token, not an API key." },
  { name: 'Meta', description: 'Health checks.' },
];

const limitText = (limits: typeof IP_LIMITS) => limits.map(l => `${l.max.toLocaleString('en')} a ${l.windowSeconds === 60 ? 'minute' : l.windowSeconds === 3600 ? 'hour' : 'day'}`).join(' and ');

const DESCRIPTION = `CVE, KEV, threat actor, vendor and news data from WhatCyber.

**Authentication.** Create an API key in Settings > API & Integrations and send it as \`Authorization: Bearer wc_live_...\` or \`X-API-Key: wc_live_...\`. Never send a key in a URL, and never put one in browser code. The API is admin-only during the beta.

**Rate limits.** ${limitText(IP_LIMITS)} per IP address, then ${limitText(ADMIN_LIMITS)} per account. Every response carries \`RateLimit-Limit\`, \`RateLimit-Remaining\` and \`RateLimit-Reset\`; a 429 adds \`Retry-After\` in seconds.

**Errors.** Every error has the same shape: \`{"error": {"code", "message", "details"?}, "request_id"}\`. Branch on \`error.code\`, not on the message. Quote \`request_id\` when you contact us.

**Versioning.** New fields, endpoints, parameters and error codes can appear at any time, so ignore fields you do not know. Breaking changes only come with a new major version (/v2), and an old version keeps working for at least 12 months after it is deprecated, announced by \`Deprecation\` and \`Sunset\` headers. See the changelog: ${DOCS_URL}/changelog.

Guides: ${DOCS_URL}`;

const REQUEST_ID = '0b9c6a4e-3f1d-4c55-9a7e-2d8f1e6b5c43';
const errorExample = (code: string, message: string, details?: Record<string, unknown>) =>
  ({ error: { code, message, ...(details ? { details } : {}) }, request_id: REQUEST_ID });

const ERROR_EXAMPLES: Record<string, unknown> = {
  400: errorExample('validation_error', 'The request is not valid.', { fields: [{ field: 'page_size', message: 'Number must be less than or equal to 100' }] }),
  401: errorExample('invalid_token', 'The API key or token is invalid, revoked or expired.'),
  403: errorExample('insufficient_scope', 'This API key does not have the catalog:read scope.', { required_scope: 'catalog:read' }),
  404: errorExample('not_found', 'No CVE with id CVE-2099-0001.'),
  409: errorExample('key_limit', 'You already have 5 active keys. Revoke one first.'),
  429: errorExample('rate_limited', 'Too many requests. Wait for the time in Retry-After.'),
  500: errorExample('internal_error', 'Something went wrong. Quote the request id if you contact us.'),
  503: errorExample('unavailable', 'The API is not accepting requests right now.'),
};

const SESSION_REQUIRED = errorExample('session_required', 'Manage keys from Settings while signed in. API keys cannot manage keys.');

const KEY_SUMMARY = {
  id: '3f6c2b1e-8a4d-4e7f-9b2c-5d1a0e9f8c7b',
  key_id: 'Ab3dEf6hJk9mNp2q',
  name: 'Splunk integration',
  scopes: ['catalog:read', 'kev:read', 'actors:read', 'news:read', 'stats:read'],
  created_at: '2026-12-01T09:30:00.000Z',
  last_used_at: '2026-12-13T08:12:44.000Z',
  expires_at: null,
  suspended_at: null,
};

// Success examples for routes that have no production capture (account data is private).
export const STATIC_EXAMPLES: Record<string, unknown> = {
  'GET /ping': { status: 'ok', version: 'v1', time: '2026-12-13T08:00:00.000Z' },
  'GET /me': {
    key: { key_id: 'Ab3dEf6hJk9mNp2q', name: 'Splunk integration', scopes: ['catalog:read', 'kev:read'], created_at: '2026-12-01T09:30:00.000Z', expires_at: null },
    plan: { id: 'beta', name: 'Private beta' },
    limits: [
      { name: 'minute', limit: 60, window_seconds: 60, used: 3, remaining: 57, resets_at: '2026-12-14T08:01:00.000Z' },
      { name: 'day', limit: 1000, window_seconds: 86400, used: 214, remaining: 786, resets_at: '2026-12-15T00:00:00.000Z' },
    ],
    usage_today: { date: '2026-12-14', requests: 211, errors: 2, rate_limited: 0 },
  },
  'GET /status': {
    status: 'ok',
    api_version: 'v1',
    time: '2026-12-14T08:00:00.000Z',
    datasets: [
      { id: 'cves', name: 'CVEs', status: 'ok', last_synced_at: '2026-12-14T07:17:42.000Z', record_count: 291204, source_updated_at: null, stale_after_hours: 30, schedule: 'At least daily from NVD and CVE.org', message: null },
      { id: 'kev', name: 'CISA KEV', status: 'ok', last_synced_at: '2026-12-14T00:00:31.000Z', record_count: 1484, source_updated_at: '2026-12-12T17:00:00.000Z', stale_after_hours: 30, schedule: 'Daily from CISA', message: null },
      { id: 'epss', name: 'EPSS scores', status: 'degraded', last_synced_at: '2026-12-12T14:09:10.000Z', record_count: 288510, source_updated_at: '2026-12-12T00:00:00.000Z', stale_after_hours: 36, schedule: 'Daily from FIRST, after it publishes', message: 'No successful sync in the last 36 hours.' },
    ],
  },
  // Written by hand until scripts/capture-api-examples.ts can capture them from production (the
  // routes must be live first). Remove these four entries after capturing.
  'GET /stats/top-cwes': {
    results: [
      { cwe_id: 'CWE-79', name: "Improper Neutralization of Input During Web Page Generation ('Cross-site Scripting')", cve_count: 36806, kev_count: 36, kev_ratio: 0.000978 },
      { cwe_id: 'CWE-89', name: "Improper Neutralization of Special Elements used in an SQL Command ('SQL Injection')", cve_count: 13556, kev_count: 41, kev_ratio: 0.003024 },
    ],
  },
  'GET /stats/industries': { results: [{ name: 'Healthcare', articles: 412 }, { name: 'Government', articles: 388 }] },
  'GET /malware/families': {
    count: 2730,
    next: 'https://api.whatcyber.com/v1/malware/families?page_size=2&page=2',
    previous: null,
    results: [
      { family: 'AgentTesla', type: 'Malware', total_samples: 52114, first_seen: '2020-02-13', last_seen: '2026-12-19' },
      { family: 'Formbook', type: 'Malware', total_samples: 31872, first_seen: '2020-02-13', last_seen: '2026-12-19' },
    ],
    source: { name: 'MalwareBazaar', provider: 'abuse.ch', url: 'https://bazaar.abuse.ch/' },
  },
  'GET /malware/daily': {
    family: 'AgentTesla',
    type: null,
    from: '2026-12-17',
    to: '2026-12-19',
    results: [{ date: '2026-12-17', samples: 31 }, { date: '2026-12-18', samples: 27 }, { date: '2026-12-19', samples: 35 }],
    source: { name: 'MalwareBazaar', provider: 'abuse.ch', url: 'https://bazaar.abuse.ch/' },
  },
  'GET /account/keys': { keys: [KEY_SUMMARY], max_active_keys: 5, can_create_keys: true, create_blocked_reason: null },
  'POST /account/keys': { key: 'wc_live_Ab3dEf6hJk9mNp2q.<secret shown once>', api_key: { ...KEY_SUMMARY, last_used_at: null } },
  'PATCH /account/keys/{id}': KEY_SUMMARY,
  'GET /account/api-usage': {
    days: [
      { date: '2026-12-11', requests: 412, errors: 3, rate_limited: 0 },
      { date: '2026-12-12', requests: 388, errors: 1, rate_limited: 2 },
      { date: '2026-12-13', requests: 157, errors: 0, rate_limited: 0 },
    ],
    totals: { requests: 957, errors: 4, rate_limited: 2 },
    keys: [{ key_id: 'Ab3dEf6hJk9mNp2q', name: 'Splunk integration', requests: 957, errors: 4, rate_limited: 2 }],
    routes: [{ route_group: 'changes', requests: 610 }, { route_group: 'cves', requests: 347 }],
    quota: [
      { name: 'minute', limit: 60, window_seconds: 60, used: 4, remaining: 56, resets_at: '2026-12-13T08:01:00.000Z' },
      { name: 'day', limit: 1000, window_seconds: 86400, used: 157, remaining: 843, resets_at: '2026-12-14T00:00:00.000Z' },
    ],
  },
};

export const SUCCESS_EXAMPLES: Record<string, unknown> = { ...EXAMPLES, ...STATIC_EXAMPLES };

const ref = (kind: string, name: string) => ({ $ref: `#/components/${kind}/${name}` });

const HEADERS = {
  'RateLimit-Limit': { description: 'Requests allowed in the tightest current window.', schema: { type: 'integer' }, example: 30 },
  'RateLimit-Remaining': { description: 'Requests left in that window.', schema: { type: 'integer' }, example: 29 },
  'RateLimit-Reset': { description: 'Seconds until that window resets.', schema: { type: 'integer' }, example: 41 },
  'RateLimit-Policy': { description: 'Every window that applies, as limit;w=seconds.', schema: { type: 'string' }, example: '30;w=60, 60;w=60, 1000;w=86400' },
  'X-Request-Id': { description: 'Quote this when you contact us.', schema: { type: 'string', format: 'uuid' }, example: REQUEST_ID },
  'Retry-After': { description: 'Seconds to wait before trying again.', schema: { type: 'integer' }, example: 41 },
};
const COMMON_HEADERS = Object.fromEntries(['RateLimit-Limit', 'RateLimit-Remaining', 'RateLimit-Reset', 'RateLimit-Policy', 'X-Request-Id'].map(h => [h, ref('headers', h)]));

// Shared responses that middleware can return on any route.
const SHARED_RESPONSES: Record<string, { name: string; description: string }> = {
  401: { name: 'Unauthorized', description: 'No API key, or the key is invalid, revoked or expired' },
  429: { name: 'RateLimited', description: 'Rate limit reached. Wait for Retry-After seconds' },
  500: { name: 'InternalError', description: 'Unexpected error. Quote request_id if you contact us' },
  503: { name: 'Unavailable', description: 'The API cannot check access right now. Retry with backoff' },
};

type Doc = Record<string, any>;

// Routes that need no key: no 401, and no security requirement.
export const PUBLIC_OPERATIONS = new Set(['GET /status']);

export function buildSpec(v1: OpenAPIHono<any>): Doc {
  const doc: Doc = v1.getOpenAPI31Document({
    openapi: '3.1.0',
    info: {
      title: 'WhatCyber API',
      version: API_VERSION,
      description: DESCRIPTION,
      termsOfService: 'https://whatcyber.com/terms',
      contact: { name: 'WhatCyber', url: 'https://whatcyber.com/contact' },
    },
    externalDocs: { description: 'Guides and quick start', url: DOCS_URL },
    servers: [{ url: 'https://api.whatcyber.com/v1', description: 'Production' }],
    security: [{ bearerAuth: [] }, { apiKeyHeader: [] }],
    tags: TAGS,
  });

  doc.components ??= {};
  doc.components.securitySchemes = {
    bearerAuth: { type: 'http', scheme: 'bearer', description: 'An API key: Authorization: Bearer wc_live_...' },
    apiKeyHeader: { type: 'apiKey', in: 'header', name: 'X-API-Key', description: 'An API key: X-API-Key: wc_live_...' },
    sessionToken: { type: 'http', scheme: 'bearer', description: "The site's sign-in token. Only the /account routes accept it." },
  };
  doc.components.headers = HEADERS;
  doc.components.responses = Object.fromEntries(Object.entries(SHARED_RESPONSES).map(([status, { name, description }]) => [name, {
    description,
    headers: status === '429' ? { ...COMMON_HEADERS, 'Retry-After': ref('headers', 'Retry-After') } : { ...COMMON_HEADERS },
    content: { 'application/json': { schema: ref('schemas', 'Error'), example: ERROR_EXAMPLES[status] } },
  }]));

  for (const [path, item] of Object.entries<Doc>(doc.paths)) {
    for (const [method, op] of Object.entries<Doc>(item)) {
      const key = `${method.toUpperCase()} ${path}`;
      const operationId = OPERATION_IDS[key];
      if (!operationId) throw new Error(`No operationId for ${key}: add one to OPERATION_IDS`);
      op.operationId = operationId;
      const account = path.startsWith('/account/');
      if (account) op.security = [{ sessionToken: [] }];
      const open = PUBLIC_OPERATIONS.has(key);
      if (open) op.security = [];

      for (const [status, response] of Object.entries<Doc>(op.responses)) {
        if ('$ref' in response) continue;
        response.headers = { ...COMMON_HEADERS, ...(response.headers ?? {}) };
        const json = response.content?.['application/json'];
        if (!json) continue;
        if (Number(status) >= 400) {
          // Account routes keep their own 401 and 403: they are about the sign-in token, not a key.
          if (account && (status === '401' || status === '403')) {
            json.example ??= status === '403' ? SESSION_REQUIRED : ERROR_EXAMPLES[401];
            continue;
          }
          if (SHARED_RESPONSES[status]) { op.responses[status] = ref('responses', SHARED_RESPONSES[status].name); continue; }
          json.example ??= ERROR_EXAMPLES[status];
        } else if (SUCCESS_EXAMPLES[key] !== undefined) {
          json.example = SUCCESS_EXAMPLES[key];
        }
      }
      for (const [status, { name }] of Object.entries(SHARED_RESPONSES)) {
        if (open && status === '401') continue;
        op.responses[status] ??= ref('responses', name);
      }
    }
  }
  return doc;
}

let cached: string | undefined;
// The spec never changes while the function runs, so build it once.
export function specJson(v1: OpenAPIHono<any>): string {
  cached ??= JSON.stringify(buildSpec(v1), null, 2) + '\n';
  return cached;
}
