// CVE pages read the CVE record from R2 (cves/<id>.json). The NVD sync only stores CVEs published
// since 2021, so when CISA adds an older CVE to KEV its page has no record and falls back to the
// database, which wakes Neon. The KEV sync calls this to fetch those records from NVD.
import { buildStoredCve, type StoredCve } from './nvd.js';
import { cveRecordExists, uploadCveToR2 } from './r2.js';

const NVD_CVE_URL = 'https://services.nvd.nist.gov/rest/json/cves/2.0?cveId=';
// With an API key NVD allows 50 requests per 30 seconds.
const NVD_GAP_MS = 700;

export interface FillDeps {
  exists(cveId: string): Promise<boolean>;
  fetchCve(cveId: string): Promise<any | null>;
  upload(cveId: string, record: StoredCve): Promise<boolean>;
  wait(ms: number): Promise<void>;
  now(): number;
}

async function fetchFromNvd(cveId: string): Promise<any | null> {
  const response = await fetch(NVD_CVE_URL + encodeURIComponent(cveId), {
    headers: { apiKey: process.env.NVD_API_KEY || '', 'User-Agent': 'ThreatIntelDigest/1.0', Accept: 'application/json' },
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) throw new Error(`NVD answered ${response.status}`);
  const data = await response.json();
  return data.vulnerabilities?.[0]?.cve ?? null;
}

const defaultDeps: FillDeps = {
  exists: cveRecordExists,
  fetchCve: fetchFromNvd,
  upload: uploadCveToR2,
  wait: ms => new Promise(resolve => setTimeout(resolve, ms)),
  now: () => Date.now(),
};

export interface FillResult {
  missing: number;
  written: string[];
  // Not in NVD yet, or the request failed. The next run tries again.
  skipped: string[];
}

// Writes at most `limit` records and starts no request that would begin after `budgetMs`, so it fits in the
// cron's time limit. Whatever is left is picked up by the next run.
export async function fillMissingCveRecords(
  cveIds: string[],
  { limit = 25, budgetMs = 30_000 }: { limit?: number; budgetMs?: number } = {},
  deps: FillDeps = defaultDeps,
): Promise<FillResult> {
  const started = deps.now();
  const missing: string[] = [];
  let next = 0;
  await Promise.all(Array.from({ length: 25 }, async () => {
    while (next < cveIds.length) {
      const cveId = cveIds[next++];
      if (!(await deps.exists(cveId))) missing.push(cveId);
    }
  }));
  missing.sort();

  const written: string[] = [];
  const skipped: string[] = [];
  for (const cveId of missing) {
    const tried = written.length + skipped.length;
    const gap = tried > 0 ? NVD_GAP_MS : 0;
    if (tried >= limit || deps.now() - started + gap > budgetMs) break;
    await deps.wait(gap);
    try {
      const cve = await deps.fetchCve(cveId);
      if (cve && (await deps.upload(cveId, buildStoredCve(cve)))) written.push(cveId);
      else skipped.push(cveId);
    } catch (error) {
      console.error(`[kev-records] ${cveId}:`, error);
      skipped.push(cveId);
    }
  }
  return { missing: missing.length, written, skipped };
}
