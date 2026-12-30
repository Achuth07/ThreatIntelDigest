import { beforeAll, describe, expect, it } from 'vitest';
import { sql } from 'drizzle-orm';
import { useTestDb } from '../helpers/db.js';
import { ACTOR_ID } from '../helpers/seed.js';
import { getDb } from '../../server/db.js';
import { linkedActors } from '../../server/api-v1/lib/cve-sql.js';
import { rebuildNewsActorCves } from '../../server/services/actor-news.js';
import { ADVISORY_LINKS, advisoryRows, syncAdvisoryActorCves, type AdvisoryLink } from '../../server/services/advisory-links.js';

useTestDb();
let db: any;
beforeAll(() => { db = getDb(); });

const link = (over: Partial<AdvisoryLink> = {}): AdvisoryLink => ({ advisory: 'aa24-001a', attackId: 'G9999', actor: 'Test Panda', cves: ['CVE-2024-0002'], quote: 'Test Panda exploited {cve}.', ...over });
const stored = async () => (await db.execute(sql`SELECT threat_group_id, cve_id, confidence, evidence, evidence_url, evidence_count FROM actor_cves WHERE source = 'advisory' ORDER BY cve_id`)).rows;

describe('the reviewed advisory list', () => {
  it('has well-formed entries whose quote names every CVE', () => {
    for (const entry of ADVISORY_LINKS) {
      expect(entry.advisory).toMatch(/^aa\d{2}-\d{3}[a-z]$/);
      expect(entry.attackId).toMatch(/^G\d{4}$/);
      for (const cve of entry.cves) {
        expect(cve).toMatch(/^CVE-\d{4}-\d{4,7}$/);
        expect(entry.quote.includes(cve) || entry.quote.includes('{cve}'), `${entry.advisory} ${cve}`).toBe(true);
      }
    }
  });

  it('gives each ATT&CK ID one actor name', () => {
    const names = new Map<string, string>();
    for (const { attackId, actor } of ADVISORY_LINKS) expect(names.get(attackId) ?? actor).toBe(actor), names.set(attackId, actor);
  });

  it('keeps one row per actor and CVE: a plain statement first, then the newest advisory', () => {
    const rows = advisoryRows([
      link({ advisory: 'aa20-001a' }), link({ advisory: 'aa22-001a' }), link({ advisory: 'aa24-001a', hedged: true }),
    ]);
    expect(rows).toEqual([{
      attackId: 'G9999', cveId: 'CVE-2024-0002', confidence: 'high', evidence: 'Test Panda exploited CVE-2024-0002.',
      evidenceUrl: 'https://www.cisa.gov/news-events/cybersecurity-advisories/aa22-001a', evidenceCount: 3,
    }]);
  });
});

describe('syncAdvisoryActorCves', () => {
  it('adds, leaves alone, updates and removes links', async () => {
    const both = [link({ cves: ['CVE-2024-0002', 'CVE-2024-0003'] })];
    expect(await syncAdvisoryActorCves(db, both)).toEqual({ links: 2, written: 2, removed: 0, unknownActors: [] });
    expect(await stored()).toMatchObject([
      { threat_group_id: ACTOR_ID, cve_id: 'CVE-2024-0002', confidence: 'high', evidence: 'Test Panda exploited CVE-2024-0002.', evidence_count: 1 },
      { cve_id: 'CVE-2024-0003' },
    ]);
    expect(await syncAdvisoryActorCves(db, both)).toMatchObject({ links: 2, written: 0, removed: 0 });
    expect(await syncAdvisoryActorCves(db, [link({ hedged: true })])).toMatchObject({ links: 1, written: 1, removed: 1 });
    expect(await stored()).toMatchObject([{ cve_id: 'CVE-2024-0002', confidence: 'low' }]);
  });

  it('reports actors it has no active profile for, and links nothing to them', async () => {
    expect(await syncAdvisoryActorCves(db, [link({ attackId: 'G0000' })])).toMatchObject({ links: 0, unknownActors: ['G0000'] });
    expect(await stored()).toEqual([]);
  });

  it('leaves other sources alone, survives the news rebuild, and shows in the API lookup', async () => {
    await syncAdvisoryActorCves(db, [link()]);
    await rebuildNewsActorCves(db);
    expect(await stored()).toHaveLength(1);
    const { rows } = await db.execute(sql`SELECT count(*)::int AS n FROM actor_cves WHERE source = 'attack'`);
    expect(rows[0].n).toBeGreaterThan(0);
    expect(await linkedActors(db, 'CVE-2024-0002')).toMatchObject([{ name: 'Test Panda', source: 'advisory', confidence: 'high' }]);
  });
});
