import { beforeAll, expect, it } from 'vitest';
import { getDb } from '../../server/db.js';
import { syncAdvisoryActorCves } from '../../server/services/advisory-links.js';
import { useTestDb } from '../helpers/db.js';
import { apiKey, call } from '../helpers/request.js';

// Links from CISA advisories (WHA-115), as the API and the MCP server show them.

useTestDb();
let key: string;
beforeAll(async () => {
  key = await apiKey(['catalog:read', 'kev:read', 'actors:read', 'news:read']);
  await syncAdvisoryActorCves(getDb() as any, [
    { advisory: 'aa24-001a', attackId: 'G9999', actor: 'Test Panda', cves: ['CVE-2025-9999'], quote: 'Test Panda exploited CVE-2025-9999.' },
  ]);
});
const url = 'https://www.cisa.gov/news-events/cybersecurity-advisories/aa24-001a';

it('beats a news link on the KEV entry and quotes the advisory', async () => {
  const body = await (await call('/api/v1/kev/CVE-2025-9999?include=threat_actors', { key })).json();
  expect(body.threat_actors).toMatchObject([{ name: 'Test Panda', source: 'advisory', confidence: 'high', evidence: 'Test Panda exploited CVE-2025-9999.', evidence_url: url }]);
});

it("lists every source on the actor's CVEs", async () => {
  const body = await (await call('/api/v1/threat-actors/G9999/cves', { key })).json();
  expect(body.results.find((c: any) => c.cve_id === 'CVE-2025-9999')).toMatchObject({ confidence: 'high', sources: ['advisory', 'news'], evidence_url: url });
});

it('is named as a CISA advisory to AI agents, not as a news co-mention', async () => {
  const res = await call('/mcp', { method: 'POST', key, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'list_kev', arguments: { vendor: 'Apache' } } } });
  const data = JSON.parse((await res.json()).result.content[0].text);
  expect(data.entries[0].threat_actors).toEqual([{ name: 'Test Panda', attack_id: 'G9999', confidence: 'high', source: 'CISA advisory' }]);
});
