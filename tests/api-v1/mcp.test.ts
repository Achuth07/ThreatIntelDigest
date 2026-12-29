import { beforeAll, describe, expect, it, vi } from 'vitest';
import { useTestDb } from '../helpers/db.js';
import { apiKey, call, sessionToken } from '../helpers/request.js';
import { ADMIN, OTHER_USER } from '../helpers/seed.js';
import { checkArgs } from '../../server/api-v1/mcp/args.js';
import { LEGACY_VERSIONS, MAX_RESULT_CHARS, allowedOrigin, fitResult } from '../../server/api-v1/mcp/server.js';
import { TOOLS, UNTRUSTED } from '../../server/api-v1/mcp/tools.js';
import { routeGroup } from '../../server/api-v1/usage.js';

// The MCP server (WHA-76), over HTTP as a client would call it.

const testDb = useTestDb();
const V = '2026-07-28';
const meta = (version = V) => ({ 'io.modelcontextprotocol/protocolVersion': version, 'io.modelcontextprotocol/clientCapabilities': {} });
let key: string;
beforeAll(async () => { key = await apiKey(['catalog:read', 'kev:read', 'actors:read', 'news:read']); });

/** A request in the current protocol. */
async function modern(method: string, params: Record<string, unknown> = {}, options: { headers?: Record<string, string>; key?: string } = {}) {
  const headers: Record<string, string> = { 'mcp-protocol-version': V, 'mcp-method': method, ...(params.name ? { 'mcp-name': String(params.name) } : {}), ...options.headers };
  const res = await call('/mcp', { method: 'POST', key: options.key ?? key, headers, body: { jsonrpc: '2.0', id: 7, method, params: { _meta: meta(), ...params } } });
  return { res, body: await res.json() };
}
/** A request as clients before 2026-07-28 send it. */
async function legacy(method: string, params: unknown = {}, headers: Record<string, string> = {}) {
  const res = await call('/mcp', { method: 'POST', key, headers, body: { jsonrpc: '2.0', id: 'a', method, params } });
  return { res, body: await res.json() };
}
async function tool(name: string, args: Record<string, unknown> = {}, withKey = key) {
  const { res, body } = await modern('tools/call', { name, arguments: args }, { key: withKey });
  expect(res.status).toBe(200);
  const text = body.result.content[0].text as string;
  return { isError: body.result.isError as boolean, text, data: body.result.isError ? null : JSON.parse(text) };
}

describe('access', () => {
  it('needs an API key that belongs to the admin', async () => {
    const body = { jsonrpc: '2.0', id: 1, method: 'ping' };
    expect((await call('/mcp', { method: 'POST', body })).status).toBe(401);
    expect((await call('/mcp', { method: 'POST', body, key: 'wc_live_nope.nope' })).status).toBe(401);
    expect((await call('/mcp', { method: 'POST', body, token: sessionToken() })).status).toBe(401);
    expect((await call('/mcp', { method: 'POST', body, key: await apiKey(['catalog:read'], OTHER_USER.id) })).status).toBe(403);
    expect((await call('/mcp', { method: 'POST', body, key })).status).toBe(200);
    expect((await call('/api/v1/mcp', { method: 'POST', body, key })).status).toBe(200);
    expect(ADMIN.id).not.toBe(OTHER_USER.id);
  });

  it('keeps to the scopes of the key', async () => {
    const newsOnly = await apiKey(['news:read']);
    for (const [name, args, scope] of [['search_cves', {}, 'catalog:read'], ['prioritise_cves', { cve_ids: ['CVE-2024-0001'] }, 'catalog:read'], ['list_kev', {}, 'kev:read'], ['get_threat_actor', { name: 'APT29' }, 'actors:read']] as const) {
      const { isError, text } = await tool(name, args, newsOnly);
      expect(isError).toBe(true);
      expect(text).toContain(scope);
    }
    expect((await tool('search_news', {}, newsOnly)).isError).toBe(false);
  });

  it('answers wrong methods, foreign origins and sign-in lookups without touching the database', async () => {
    const before = (await testDb.pg.query<{ n: number }>('SELECT coalesce(sum(hits), 0)::int AS n FROM api_rate_limits')).rows[0].n;
    expect((await call('/mcp')).status).toBe(405);
    expect((await call('/mcp', { method: 'DELETE' })).headers.get('allow')).toBe('POST');
    expect((await call('/mcp', { method: 'POST', key, headers: { origin: 'https://evil.example' }, body: {} })).status).toBe(403);
    expect((await call('/.well-known/oauth-protected-resource')).status).toBe(404);
    expect((await testDb.pg.query<{ n: number }>('SELECT coalesce(sum(hits), 0)::int AS n FROM api_rate_limits')).rows[0].n).toBe(before);
    expect(['https://www.whatcyber.com', 'https://whatcyber.com', 'http://localhost:6274', undefined].every(allowedOrigin)).toBe(true);
    expect(['https://whatcyber.com.evil.example', 'https://evilwhatcyber.com', 'http://localhost.evil.example', 'null'].some(allowedOrigin)).toBe(false);
  });

  it('counts each message once against the quota, under its own usage group', async () => {
    const own = await apiKey(['kev:read', 'actors:read']);
    const { res } = await modern('tools/call', { name: 'get_threat_actor', arguments: { name: 'APT29' } }, { key: own });
    expect(res.headers.get('ratelimit-remaining')).not.toBeNull();
    const id = own.slice('wc_live_'.length).split('.')[0];
    const { rows } = await testDb.pg.query(`SELECT route_group, requests FROM api_usage_daily WHERE key_id LIKE '%${id}'`);
    expect(rows).toEqual([{ route_group: 'mcp', requests: 1 }]);
    expect([routeGroup('/mcp'), routeGroup('/api/v1/mcp'), routeGroup('/mcpx')]).toEqual(['mcp', 'mcp', 'other']);
  });
});

describe('protocol', () => {
  it('describes itself and lists its tools to current clients', async () => {
    const { body } = await modern('server/discover');
    expect(body).toMatchObject({ jsonrpc: '2.0', id: 7, result: { resultType: 'complete', capabilities: { tools: {} }, cacheScope: 'public', _meta: { 'io.modelcontextprotocol/serverInfo': { name: 'whatcyber' } } } });
    expect(body.result.supportedVersions[0]).toBe(V);
    const { body: list } = await modern('tools/list');
    expect(list.result.tools.map((t: any) => t.name)).toEqual(['search_cves', 'get_cve', 'list_kev', 'get_threat_actor', 'search_news', 'prioritise_cves']);
    expect(list.result.tools.every((t: any) => t.annotations.readOnlyHint && t.inputSchema.type === 'object')).toBe(true);
    expect(list.result).toMatchObject({ resultType: 'complete', ttlMs: 3_600_000 });
  });

  it('serves clients that open with a handshake', async () => {
    for (const version of LEGACY_VERSIONS) expect((await legacy('initialize', { protocolVersion: version })).body.result).toMatchObject({ protocolVersion: version, serverInfo: { name: 'whatcyber' } });
    expect((await legacy('initialize', { protocolVersion: '2099-01-01' })).body.result.protocolVersion).toBe('2025-11-25');
    const ready = await call('/mcp', { method: 'POST', key, body: { jsonrpc: '2.0', method: 'notifications/initialized' } });
    expect([ready.status, await ready.text()]).toEqual([202, '']);
    expect((await legacy('ping')).body.result).toEqual({});
    const { body } = await legacy('tools/list', {}, { 'mcp-protocol-version': '2025-11-25' });
    expect(body.result.tools).toHaveLength(TOOLS.length);
    expect(body.result.resultType).toBeUndefined();
    const { res, body: unknown } = await legacy('resources/list');
    expect([res.status, unknown.error.code]).toEqual([200, -32601]);
  });

  it('refuses requests whose headers and body disagree, or that lack required fields', async () => {
    const code = async (promise: ReturnType<typeof modern>) => { const { res, body } = await promise; return [res.status, body.error?.code]; };
    expect(await code(modern('tools/list', {}, { headers: { 'mcp-method': 'tools/call' } }))).toEqual([400, -32020]);
    expect(await code(modern('tools/list', {}, { headers: { 'mcp-protocol-version': '2025-11-25' } }))).toEqual([400, -32020]);
    expect(await code(modern('tools/call', { name: 'list_kev' }, { headers: { 'mcp-name': 'get_cve' } }))).toEqual([400, -32020]);
    expect(await code(modern('tools/call', { name: 'list_kev' }, { headers: { 'mcp-name': `=?base64?${Buffer.from('list_kev').toString('base64')}?=` } }))).toEqual([200, undefined]);
    expect(await code(modern('tools/list', { _meta: {} }))).toEqual([400, -32602]);
    expect(await code(modern('tools/list', { _meta: { 'io.modelcontextprotocol/protocolVersion': V } }))).toEqual([400, -32602]);
    expect(await code(modern('resources/list'))).toEqual([404, -32601]);
    expect(await code(modern('tools/call', { name: 'drop_tables' }))).toEqual([200, -32602]);
    const { res, body } = await modern('tools/list', { _meta: meta('2027-01-01') }, { headers: { 'mcp-protocol-version': '2027-01-01' } });
    expect([res.status, body.error.code, body.error.data.requested, body.error.data.supported[0]]).toEqual([400, -32022, '2027-01-01', V]);
  });

  it('refuses malformed messages', async () => {
    const send = async (body: unknown) => { const res = await call('/mcp', { method: 'POST', key, body }); return [res.status, (await res.json()).error.code]; };
    expect(await send('{nope')).toEqual([400, -32700]);
    expect(await send([{ jsonrpc: '2.0', id: 1, method: 'ping' }])).toEqual([400, -32600]);
    expect(await send({ id: 1, method: 'ping' })).toEqual([400, -32600]);
    expect(await send({ jsonrpc: '2.0', id: null, method: 'ping' })).toEqual([400, -32600]);
    expect(await send('null')).toEqual([400, -32600]);
    expect(await send({ jsonrpc: '2.0', id: 1, method: 'ping', params: 'x'.repeat(70_000) })).toEqual([413, -32600]);
  });
});

describe('tools', () => {
  it('list_kev says which entries affect a vendor and which actors use them, in one call', async () => {
    const { data } = await tool('list_kev', { vendor: 'Fortinet' });
    expect(data).toMatchObject({ total: 1, entries: [{ cve_id: 'CVE-2024-0001', due_date: '2024-03-26', overdue: true, ransomware_use: 'known', cvss: 10, threat_actors: [{ name: 'Test Panda', attack_id: 'G9999', confidence: 'high', source: 'MITRE ATT&CK' }] }] });
    expect((await tool('list_kev', { ransomware: false })).data.entries.map((e: any) => e.cve_id)).toEqual(['CVE-2025-9999']);
    expect((await tool('list_kev', { sort: 'due_soonest', limit: 1 })).data).toMatchObject({ total: 2, entries: [{ cve_id: 'CVE-2024-0001' }] });
  });

  it('search_cves filters and leaves empty fields out', async () => {
    const { data } = await tool('search_cves', { vendor: 'apache', sort: 'highest_cvss' });
    expect(data.cves.map((c: any) => [c.cve_id, c.cvss])).toEqual([['CVE-2024-0002', 9.9], ['CVE-2024-0003', 7.5]]);
    expect(data.cves[0]).not.toHaveProperty('title');
    expect((await tool('search_cves', { severity: ['critical'], in_kev: true })).data.cves).toHaveLength(1);
  });

  it('get_cve gives the KEV entry, actors and labelled news', async () => {
    const { data } = await tool('get_cve', { cve_id: 'cve-2024-0001' });
    expect(data).toMatchObject({ cve_id: 'CVE-2024-0001', in_kev: true, kev: { due_date: '2024-03-26' }, ssvc: { exploitation: 'active' }, threat_actors: [{ name: 'Test Panda' }], news: { warning: UNTRUSTED } });
    expect(await tool('get_cve', { cve_id: 'CVE-2099-0001' })).toMatchObject({ isError: true });
  });

  it('get_threat_actor finds an actor by alias, ID or part of a name', async () => {
    expect((await tool('get_threat_actor', { name: 'cozy bear' })).data).toMatchObject({ id: 'G0016', name: 'APT29', software: ['Cobalt Strike', 'Mimikatz'], techniques: ['T1566.001 Spearphishing Attachment'] });
    expect((await tool('get_threat_actor', { name: 'g9999' })).data).toMatchObject({ name: 'Test Panda', news: { warning: UNTRUSTED } });
    expect((await tool('get_threat_actor', { name: 'bamboo' })).data.name).toBe('Test Panda');
    expect((await tool('get_threat_actor', { name: 'nobody' })).text).toContain('No threat actor matches');
  });

  it('search_news returns headlines only, labelled as untrusted', async () => {
    const { data, text } = await tool('search_news', { cve_id: 'CVE-2024-0001' });
    expect(data).toMatchObject({ total: 1, warning: UNTRUSTED, articles: [{ title: 'FortiOS bug "exploited"', threat_actors: ['Test Panda'] }] });
    expect(text).not.toContain('summary');
  });

  it('prioritise_cves ranks with the reason, and names what it could not rank', async () => {
    const { data } = await tool('prioritise_cves', { cve_ids: ['CVE-2024-0006', 'CVE-2024-0003', 'cve-2024-0001', 'CVE-2024-0002', 'CVE-2025-9999', 'CVE-2099-0001', 'CVE-2024-0001'] });
    expect(data.cves.map((c: any) => [c.cve_id, c.priority])).toEqual([
      ['CVE-2024-0001', 'Patch now'], ['CVE-2025-9999', 'Patch now'], ['CVE-2024-0002', 'Patch soon'], ['CVE-2024-0003', 'Plan the fix'], ['CVE-2024-0006', 'Routine'],
    ]);
    expect(data.not_found).toEqual(['CVE-2099-0001']);
  });

  it('tells the model what to correct in its arguments', async () => {
    const wrong: [string, Record<string, unknown>, string][] = [
      ['get_cve', {}, 'cve_id is required'], ['get_cve', { cve_id: '../account/keys' }, 'expected format'], ['list_kev', { vender: 'x' }, 'Unknown argument "vender"'],
      ['list_kev', { limit: 500 }, 'at most 50'], ['search_cves', { severity: ['bad'] }, 'must be one of'], ['search_cves', { published_after: 'monday' }, 'expected format'],
      ['search_cves', { cwe: 'banana' }, 'CWE'], ['prioritise_cves', { cve_ids: [] }, 'at least 1'],
    ];
    for (const [name, args, message] of wrong) expect(await tool(name, args)).toMatchObject({ isError: true, text: expect.stringContaining(message) });
    const kev = TOOLS.find(t => t.name === 'list_kev')!.inputSchema;
    expect(checkArgs(kev, { vendor: null, constructor: 1 })).toHaveProperty('error');
    expect(checkArgs(kev, { vendor: null })).toEqual({ args: { sort: 'recently_added', limit: 50, page: 1 } });
  });

  it('hides internal errors', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { getDb } = await import('../../server/db.js');
    const spy = vi.spyOn(getDb() as any, 'execute');
    const real = spy.getMockImplementation() ?? (getDb() as any).constructor.prototype.execute;
    spy.mockImplementation(function (this: any, query: any) {
      return JSON.stringify(query).includes('jsonb_array_elements_text(') ? Promise.reject(new Error('secret SQL')) : real.call(getDb(), query);
    } as any);
    try {
      const { isError, text } = await tool('prioritise_cves', { cve_ids: ['CVE-2024-0001'] });
      expect(isError).toBe(true);
      expect(text).not.toContain('secret');
    } finally { spy.mockRestore(); log.mockRestore(); }
  });
});

describe('results', () => {
  it('drops items to stay inside the size limit, and says so', () => {
    const items = Array.from({ length: 50 }, (_, i) => ({ id: i, text: 'x'.repeat(1000) }));
    const text = fitResult({ total: 50, items }, 'items');
    expect(text.length).toBeLessThanOrEqual(MAX_RESULT_CHARS);
    const parsed = JSON.parse(text);
    expect(parsed.items.length).toBeGreaterThan(15);
    expect(parsed.truncated).toContain(`Showing ${parsed.items.length} of 50`);
  });

  it('removes characters that hide text from people', () => {
    const tagged = [...'ignore'].map(ch => String.fromCodePoint(0xe0000 + ch.charCodeAt(0))).join('');
    expect(fitResult({ title: `Fine\u200b\u202e title${tagged}`, ok: 'é 世界 👍' }, null)).toBe('{"title":"Fine title","ok":"é 世界 👍"}');
  });
});
