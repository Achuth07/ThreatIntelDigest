import { describe, expect, it } from 'vitest';
import { sql } from 'drizzle-orm';
import { useTestDb } from '../helpers/db.js';
import { upsertVulnerabilityRows } from '../../server/services/nvd.js';

// The hourly NVD sync re-reads hours it has already stored. Re-sending a CVE whose values have not
// changed must not rewrite its row: each rewrite leaves a dead copy and new index entries, which
// grew the vulnerabilities table on Neon.

const testDb = useTestDb();

const row = (overrides: Partial<Record<string, unknown>> = {}) => {
  const r = {
    id: 'CVE-2026-1000', published: '2026-12-01T10:00:00.000Z', modified: '2026-12-02T10:00:00.000Z', status: 'Analyzed',
    v3: '7.5', v3sev: 'HIGH', vector: 'CVSS:3.1/AV:N/AC:L/PR:N/UI:N/S:U/C:H/I:N/A:N', sv: 'CVE-2026-1000 A bug. acme widget', ...overrides,
  };
  return sql`(${r.id}, ${r.published}, ${r.modified}, ${r.status}, ${r.v3}, ${r.v3sev}, ${null}, ${null}, ${'{"CWE-79"}'}::text[],
    ${'["acme"]'}::jsonb, ${r.vector}, ${'3.9'}, ${'3.6'}, ${true}, ${r.sv})`;
};

const version = async (id = 'CVE-2026-1000') =>
  (await testDb.pg.query<{ xmin: string; vuln_status: string; last_modified_date: Date }>(`SELECT xmin::text, vuln_status, last_modified_date FROM vulnerabilities WHERE id = $1`, [id])).rows[0];

describe('upsertVulnerabilityRows', () => {
  it('inserts new CVEs', async () => {
    await upsertVulnerabilityRows(testDb.db, row());
    expect((await version())?.vuln_status).toBe('Analyzed');
  });

  it('leaves an unchanged CVE alone', async () => {
    await upsertVulnerabilityRows(testDb.db, row());
    const before = await version();
    await upsertVulnerabilityRows(testDb.db, row());
    await upsertVulnerabilityRows(testDb.db, row());
    expect((await version()).xmin).toBe(before.xmin);
  });

  it('rewrites a CVE when any stored value changes', async () => {
    await upsertVulnerabilityRows(testDb.db, row());
    for (const change of [{ modified: '2026-12-03T10:00:00.000Z' }, { status: 'Modified' }, { v3: '9.8' }, { vector: null }, { sv: 'CVE-2026-1000 A worse bug. acme widget' }]) {
      const before = await version();
      await upsertVulnerabilityRows(testDb.db, row(change));
      expect((await version()).xmin, JSON.stringify(change)).not.toBe(before.xmin);
    }
  });

  it('handles a batch mixing new, changed and unchanged rows', async () => {
    await upsertVulnerabilityRows(testDb.db, row());
    const unchanged = await version();
    await upsertVulnerabilityRows(testDb.db, sql.join([row({ sv: 'CVE-2026-1000 A worse bug. acme widget' }), row({ id: 'CVE-2026-1001' })], sql`, `));
    await upsertVulnerabilityRows(testDb.db, sql.join([row({ sv: 'CVE-2026-1000 A worse bug. acme widget' }), row({ id: 'CVE-2026-1001', status: 'Rejected' })], sql`, `));
    expect((await version()).xmin).not.toBe(unchanged.xmin);
    expect((await version('CVE-2026-1001')).vuln_status).toBe('Rejected');
  });
});
