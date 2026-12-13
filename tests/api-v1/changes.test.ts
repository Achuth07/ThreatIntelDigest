import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { useTestDb } from '../helpers/db.js';
import { apiKey, call } from '../helpers/request.js';
import { expectContract } from '../helpers/contract.js';
import { encodeCursor } from '../../server/api-v1/lib/cursor.js';

// GET /v1/changes (WHA-67). Done when: a client that polls sees every change exactly once, even
// with writes while it pages.

const testDb = useTestDb();
let key: string;
beforeAll(async () => { key = await apiKey(['catalog:read']); });

// Adds an event recorded `minutesAgo` minutes ago. Events from the last 2 minutes are held back.
async function addEvent(id: string, minutesAgo: number, opts: { cve?: string; createdAt?: string; types?: string[]; name?: string } = {}) {
  await testDb.pg.query(
    `INSERT INTO cve_change_events (id, cve_id, event_name, types, change_types, created_at, recorded_at)
     VALUES ($1, $2, $3, '{"Reference"}', $4, $5, now() - make_interval(mins => $6))`,
    [id, opts.cve ?? 'CVE-2024-0001', opts.name ?? 'CVE Modified', `{${(opts.types ?? ['references']).join(',')}}`, opts.createdAt ?? '2026-12-01T00:00:00Z', minutesAgo],
  );
}

async function changes(query: string) {
  const res = await call(`/v1/changes${query ? `?${query}` : ''}`, { key });
  return { res, body: await expectContract(res, 'GET', '/changes') };
}

// Follows next_cursor until has_more is false; returns the ids seen and the cursor to keep.
async function drain(start: string, extra = '') {
  const seen: string[] = [];
  let query = start;
  let cursor = '';
  for (let i = 0; i < 50; i++) {
    const { res, body } = await changes(`${query}${extra}`);
    expect(res.status).toBe(200);
    seen.push(...body.results.map((r: any) => r.id));
    cursor = body.next_cursor;
    if (!body.has_more) break;
    query = `cursor=${encodeURIComponent(cursor)}`;
  }
  return { seen, cursor };
}

beforeEach(async () => { await testDb.pg.exec('DELETE FROM cve_change_events'); });

describe('GET /v1/changes', () => {
  it('returns events in recorded order across pages, then an up-to-date cursor', async () => {
    for (const [id, ago] of [['e1', 50], ['e2', 40], ['e3', 30], ['e4', 20], ['e5', 10]] as const) await addEvent(id, ago);
    const first = await changes('page_size=2');
    expect(first.body.results.map((r: any) => r.id)).toEqual(['e1', 'e2']);
    expect(first.body.has_more).toBe(true);
    expect(first.body.next).toContain('cursor=');
    expect(first.body.results[0]).toMatchObject({ cve_id: 'CVE-2024-0001', event: 'CVE Modified', change_types: ['references'], nvd_types: ['Reference'], links: { cve: 'https://api.whatcyber.com/v1/cves/CVE-2024-0001' } });
    const { seen } = await drain('page_size=2');
    expect(seen).toEqual(['e1', 'e2', 'e3', 'e4', 'e5']);
  });

  it('gives every change exactly once to an hourly poller, with writes during paging and late arrivals', async () => {
    await addEvent('a1', 60); await addEvent('a2', 55); await addEvent('a3', 50);
    // Poll 1 pages through what exists, while the sync writes more between its pages.
    const p1a = await changes('page_size=2');
    await addEvent('b1', 45); // recorded after the first page was served
    const rest = await drain(`cursor=${encodeURIComponent(p1a.body.next_cursor)}&page_size=2`);
    const poll1 = [...p1a.body.results.map((r: any) => r.id), ...rest.seen];
    expect(poll1).toEqual(['a1', 'a2', 'a3', 'b1']);

    // Between polls: a change to an old CVE arrives late (created long ago, recorded now), plus a
    // brand-new event still inside the settle window.
    await addEvent('late', 5, { createdAt: '2026-01-15T00:00:00Z', cve: 'CVE-2023-0005' });
    await addEvent('fresh', 0);
    const poll2 = await drain(`cursor=${encodeURIComponent(rest.cursor)}&page_size=2`);
    expect(poll2.seen).toEqual(['late']);

    // Later, once settled, the fresh event arrives once; nothing earlier repeats.
    await testDb.pg.exec(`UPDATE cve_change_events SET recorded_at = now() - interval '3 minutes' WHERE id = 'fresh'`);
    const poll3 = await drain(`cursor=${encodeURIComponent(poll2.cursor)}`);
    expect(poll3.seen).toEqual(['fresh']);
    const poll4 = await drain(`cursor=${encodeURIComponent(poll3.cursor)}`);
    expect(poll4.seen).toEqual([]);

    const all = [...poll1, ...poll2.seen, ...poll3.seen];
    expect(new Set(all).size).toBe(all.length);
  });

  it('starts from since on the first page, by when the change happened', async () => {
    await addEvent('old', 30, { createdAt: '2026-11-01T00:00:00Z' });
    await addEvent('new', 20, { createdAt: '2026-12-05T00:00:00Z' });
    expect((await changes('since=2026-12-01')).body.results.map((r: any) => r.id)).toEqual(['new']);
  });

  it('returns a cursor even when there is nothing yet, and later changes arrive through it', async () => {
    const empty = await changes('');
    expect(empty.body.results).toEqual([]);
    expect(empty.body.has_more).toBe(false);
    // Recorded just after the first call's horizon (and settled by the next call), so the stored
    // cursor finds it. Anything recorded earlier was already settled and visible to the first call.
    const horizon = JSON.parse(Buffer.from(empty.body.next_cursor.split('.')[0], 'base64url').toString()).r;
    await addEvent('after', 0);
    await testDb.pg.query(`UPDATE cve_change_events SET recorded_at = $1::timestamptz + interval '1 millisecond' WHERE id = 'after'`, [horizon]);
    const next = await changes(`cursor=${encodeURIComponent(empty.body.next_cursor)}`);
    expect(next.body.results.map((r: any) => r.id)).toEqual(['after']);
  });

  it('filters by change type and CVE, and ties the cursor to the filters', async () => {
    await addEvent('kev', 30, { types: ['kev_added'], name: 'CVE CISA KEV Update' });
    await addEvent('epss', 20, { types: ['epss_jump'], name: 'EPSS Score Increased', cve: 'CVE-2024-0002' });
    await addEvent('ref', 10);
    const kevOnly = await changes('change_type=kev_added,epss_jump');
    expect(kevOnly.body.results.map((r: any) => r.id)).toEqual(['kev', 'epss']);
    expect((await changes('cve=cve-2024-0002')).body.results.map((r: any) => r.id)).toEqual(['epss']);
    const mismatch = await changes(`cursor=${encodeURIComponent(kevOnly.body.next_cursor)}`);
    expect(mismatch.res.status).toBe(400);
  });

  it('rejects forged, unknown and expired cursors, and bad filters', async () => {
    const forged = await changes('cursor=eyJrIjoiY2hhbmdlcyJ9.AAAAAAAAAAAAAAAAAAAAAA');
    expect(forged.res.status).toBe(400);
    expect(forged.body.error.code).toBe('validation_error');
    const fromCves = encodeCursor({ k: 'cves', a: 'CVE-2024-0001', f: 'x' });
    expect((await changes(`cursor=${encodeURIComponent(fromCves)}`)).res.status).toBe(400);
    const { body } = await changes('');
    const fk = JSON.parse(Buffer.from(body.next_cursor.split('.')[0], 'base64url').toString()).f;
    const old = encodeCursor({ k: 'changes', r: '2026-01-01T00:00:00.000000Z', i: '', f: fk });
    const expired = await changes(`cursor=${encodeURIComponent(old)}`);
    expect(expired.res.status).toBe(400);
    expect(expired.body.error.code).toBe('cursor_expired');
    expect((await changes('change_type=everything')).res.status).toBe(400);
    expect((await changes('page_size=501')).res.status).toBe(400);
  });

  it('needs catalog:read', async () => {
    expect((await call('/v1/changes', { key: await apiKey(['news:read']) })).status).toBe(403);
  });
});

describe('cursor walks on /v1/cves and /v1/kev', () => {
  async function walk(path: string, contract: string, pageSize: number) {
    const ids: string[] = [];
    const walkKey = await apiKey(['catalog:read', 'kev:read']);
    let url = `${path}${path.includes('?') ? '&' : '?'}cursor=start&page_size=${pageSize}`;
    for (let i = 0; i < 20; i++) {
      const res = await call(`/v1${url}`, { key: walkKey });
      const body = await expectContract(res, 'GET', contract);
      expect(res.status).toBe(200);
      expect(body.previous).toBeNull();
      ids.push(...body.results.map((r: any) => r.cve_id));
      if (!body.next_cursor) { expect(body.next).toBeNull(); break; }
      expect(body.next).not.toContain('page=');
      url = `${path}${path.includes('?') ? '&' : '?'}cursor=${encodeURIComponent(body.next_cursor)}&page_size=${pageSize}`;
    }
    return ids;
  }

  beforeEach(async () => { await testDb.pg.exec('DELETE FROM api_keys'); });

  it('walks every CVE once in id order, ignoring page and sort', async () => {
    expect(await walk('/cves?sort=-cvss&page=9', '/cves', 2)).toEqual(['CVE-2023-0005', 'CVE-2024-0001', 'CVE-2024-0002', 'CVE-2024-0003', 'CVE-2024-0004', 'CVE-2024-0006']);
    expect(await walk('/cves?vendor=apache', '/cves', 1)).toEqual(['CVE-2024-0002', 'CVE-2024-0003']);
    expect(await walk('/vendors/apache/cves', '/vendors/{name}/cves', 1)).toEqual(['CVE-2024-0002', 'CVE-2024-0003']);
  });

  it('walks KEV entries', async () => {
    await testDb.pg.exec('DELETE FROM api_keys');
    expect(await walk('/kev', '/kev', 1)).toEqual(['CVE-2024-0001', 'CVE-2025-9999']);
  });

  it('refuses a cursor used with other filters or forged', async () => {
    const k = await apiKey(['catalog:read']);
    const first = await expectContract(await call('/v1/cves?vendor=apache&cursor=start&page_size=1', { key: k }), 'GET', '/cves');
    const other = await call(`/v1/cves?vendor=fortinet&cursor=${encodeURIComponent(first.next_cursor)}`, { key: k });
    expect(other.status).toBe(400);
    expect((await call('/v1/cves?cursor=nonsense', { key: k })).status).toBe(400);
  });

  it('points deep page requests to cursor', async () => {
    const res = await call('/v1/cves?page=101&page_size=100', { key: await apiKey(['catalog:read']) });
    expect(res.status).toBe(400);
    expect((await res.json()).error.message).toContain('cursor=start');
  });
});
