import { beforeEach, describe, expect, it, vi } from 'vitest';
import axios from 'axios';
import { fetchCisaKevData, MAX_WITHDRAWN } from '../../server/services/cisa-service.js';
import { PostgresStorage } from '../../server/postgres-storage.js';
import { useTestDb } from '../helpers/db.js';
import { apiKey, call } from '../helpers/request.js';

// The daily CISA KEV sync. CISA sometimes withdraws an entry, and our copy has to follow.
vi.mock('axios');
vi.mock('../../server/services/kev-records.js', () => ({ fillMissingCveRecords: vi.fn() }));

const testDb = useTestDb();

const item = (cveID: string) => ({
  cveID, vendorProject: 'Ping Identity', product: 'PingIDM', vulnerabilityName: `${cveID} name`, dateAdded: '2026-12-04',
  shortDescription: 'Text.', requiredAction: 'Patch.', dueDate: '2026-12-07', knownRansomwareCampaignUse: 'Unknown', notes: '',
});
const ids = async () => (await testDb.pg.query<{ cve_id: string }>('SELECT cve_id FROM known_exploited_vulnerabilities ORDER BY cve_id')).rows.map(r => r.cve_id);
const status = async () => (await testDb.pg.query<any>(`SELECT last_error, record_count::int AS n FROM dataset_status WHERE dataset = 'kev'`)).rows[0];

function sync(list: string[], count = list.length) {
  vi.mocked(axios.get).mockResolvedValue({ data: { count, dateReleased: '2026-12-31T16:00:00Z', vulnerabilities: list.map(item) } });
  return fetchCisaKevData(new PostgresStorage());
}

describe('the CISA KEV sync', () => {
  beforeEach(async () => { await testDb.pg.exec('DELETE FROM known_exploited_vulnerabilities'); });

  it('removes an entry CISA has withdrawn, and it stops counting as exploited', async () => {
    await sync(['CVE-2024-0001', 'CVE-2024-0002', 'CVE-2024-0003']);
    expect(await sync(['CVE-2024-0001', 'CVE-2024-0003', 'CVE-2026-1000'])).toMatchObject({ processed: 3, removed: 1, errors: 0 });
    expect(await ids()).toEqual(['CVE-2024-0001', 'CVE-2024-0003', 'CVE-2026-1000']);
    expect(await status()).toEqual({ last_error: null, n: 3 });
    expect((await call('/v1/kev/CVE-2024-0002', { key: await apiKey(['kev:read']) })).status).toBe(404);
    expect((await sync(['CVE-2024-0001', 'CVE-2024-0002', 'CVE-2024-0003', 'CVE-2026-1000'])).removed).toBe(0);
    expect(await ids()).toContain('CVE-2024-0002');
  });

  it('removes nothing when the download is short or empty, and reports the sync as failed', async () => {
    await sync(['CVE-2024-0001', 'CVE-2024-0002']);
    expect((await sync(['CVE-2024-0001'], 2)).removed).toBe(0);
    expect((await status()).last_error).toMatch(/2 KEV entries but sent 1; nothing removed/);
    await sync([]);
    expect(await ids()).toEqual(['CVE-2024-0001', 'CVE-2024-0002']);
    await sync(['CVE-2024-0001', 'CVE-2024-0002']);
    expect((await status()).last_error).toBeNull();
  });

  it('removes nothing when too many would go at once', async () => {
    const many = Array.from({ length: MAX_WITHDRAWN + 2 }, (_, i) => `CVE-2026-${2000 + i}`);
    await sync(many);
    expect((await sync(many.slice(0, 1))).removed).toBe(0);
    expect(await ids()).toHaveLength(many.length);
    expect((await status()).last_error).toMatch(/more than the limit of 20/);
    expect((await sync(many.slice(0, 2))).removed).toBe(MAX_WITHDRAWN);
  });

  it('removes nothing when an entry could not be saved', async () => {
    await sync(['CVE-2024-0001', 'CVE-2024-0002']);
    vi.spyOn(PostgresStorage.prototype, 'batchCreateKnownExploitedVulnerabilities').mockRejectedValueOnce(new Error('down'));
    expect(await sync(['CVE-2024-0001'])).toMatchObject({ removed: 0, errors: 1 });
    expect(await ids()).toHaveLength(2);
  });
});
