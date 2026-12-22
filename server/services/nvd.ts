
import { sql, type SQL } from 'drizzle-orm';
import { getDb } from '../db.js';
import { uploadCveToR2 } from './r2.js';
import { upsertCatalog, type CatalogEntry } from './catalog.js';

// NVD allows at most 120 days per request; smaller windows also keep each run's memory use low.
const NVD_WINDOW_DAYS = 30;
const NVD_MAX_ATTEMPTS = 5;
// A full page is several MB; without a limit a stalled response would hang the job.
const NVD_REQUEST_TIMEOUT_MS = 120_000;
const NVD_RETRYABLE_STATUSES = new Set([403, 429, 500, 502, 503, 504]);
// CVEs published before this date are not kept in Postgres (they would not fit Neon's Free plan).
// Their full records live in R2 only, the "archive", so GET /v1/cves/{id} still finds them (WHA-49).
// The daily sync keeps the archive current, but never adds archive CVEs to Postgres one by one.
export const COVERAGE_START = '2021-01-01';

const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

export function splitNvdWindows(start: Date, end: Date): { start: Date; end: Date }[] {
    const windows: { start: Date; end: Date }[] = [];
    let current = start;
    while (current < end) {
        const next = new Date(Math.min(current.getTime() + NVD_WINDOW_DAYS * 86_400_000, end.getTime()));
        windows.push({ start: current, end: next });
        current = next;
    }
    return windows;
}

export async function fetchNvdJson(url: string): Promise<any> {
    for (let attempt = 1; ; attempt++) {
        let response: Response;
        try {
            response = await fetch(url, {
                headers: {
                    'apiKey': process.env.NVD_API_KEY || '',
                    'User-Agent': 'ThreatIntelDigest/1.0',
                    'Accept': 'application/json'
                },
                signal: AbortSignal.timeout(NVD_REQUEST_TIMEOUT_MS),
            });
            if (response.ok) {
                // Read the body here too: NVD sometimes drops the connection partway through a page.
                return await response.json();
            }
        } catch (error) {
            if (attempt >= NVD_MAX_ATTEMPTS) {
                throw error;
            }
            const delay = 5_000 * attempt;
            console.warn(`[NVD Service] Request failed (${error instanceof Error ? error.message : error}). Retrying in ${delay / 1000}s...`);
            await wait(delay);
            continue;
        }
        if (attempt >= NVD_MAX_ATTEMPTS || !NVD_RETRYABLE_STATUSES.has(response.status)) {
            throw new Error(`NVD API error: ${response.status} ${response.statusText}`);
        }
        // NVD signals rate limiting with 403 over a rolling 30-second window.
        const delay = response.status === 403 || response.status === 429 ? 35_000 : 5_000 * attempt;
        console.warn(`[NVD Service] ${response.status} from NVD. Retrying in ${delay / 1000}s...`);
        await wait(delay);
    }
}

// Maps each stored CVE ID to its last-modified time, in NVD's timestamp format.
export async function getStoredLastModified(cveIds: string[]): Promise<Map<string, string>> {
    const db = getDb();
    const stored = new Map<string, string>();
    for (let i = 0; i < cveIds.length; i += 1000) {
        const result = await db.execute(sql`
          SELECT id, to_char(last_modified_date, 'YYYY-MM-DD"T"HH24:MI:SS.MS') AS last_modified
          FROM vulnerabilities
          WHERE id IN ${cveIds.slice(i, i + 1000)}
        `);
        for (const row of result.rows as { id: string; last_modified: string }[]) {
            stored.set(row.id, row.last_modified);
        }
    }
    return stored;
}

// Inserts or updates CVE rows. values is a list of tuples in the column order below. Rows whose
// values are unchanged are left alone (see the WHERE clause).
export async function upsertVulnerabilityRows(db: { execute(query: SQL): Promise<unknown> }, values: SQL): Promise<void> {
  await db.execute(sql`
    INSERT INTO vulnerabilities (
      id, published_date, last_modified_date, vuln_status,
      cvss_v3_score, cvss_v3_severity, cvss_v2_score, cvss_v2_severity,
      weaknesses, vendors,
      cvss_vector, exploitability_score, impact_score,
      has_r2_backing, search_vector
    )
    VALUES ${values}
    ON CONFLICT (id) DO UPDATE SET
      published_date = EXCLUDED.published_date,
      last_modified_date = EXCLUDED.last_modified_date,
      vuln_status = EXCLUDED.vuln_status,
      cvss_v3_score = EXCLUDED.cvss_v3_score,
      cvss_v3_severity = EXCLUDED.cvss_v3_severity,
      cvss_v2_score = EXCLUDED.cvss_v2_score,
      cvss_v2_severity = EXCLUDED.cvss_v2_severity,
      weaknesses = EXCLUDED.weaknesses,
      vendors = EXCLUDED.vendors,
      cvss_vector = EXCLUDED.cvss_vector,
      exploitability_score = EXCLUDED.exploitability_score,
      impact_score = EXCLUDED.impact_score,
      has_r2_backing = EXCLUDED.has_r2_backing,
      search_vector = EXCLUDED.search_vector
    -- The hourly sync re-reads the last 7 hours, so most CVEs it sees are already stored as
    -- they are. Rewriting an unchanged row still leaves a dead copy and a new entry in every
    -- index, which grew the table by about 25,000 rewrites a day. Only write real changes.
    WHERE (vulnerabilities.published_date, vulnerabilities.last_modified_date, vulnerabilities.vuln_status,
           vulnerabilities.cvss_v3_score, vulnerabilities.cvss_v3_severity, vulnerabilities.cvss_v2_score,
           vulnerabilities.cvss_v2_severity, vulnerabilities.weaknesses, vulnerabilities.vendors,
           vulnerabilities.cvss_vector, vulnerabilities.exploitability_score, vulnerabilities.impact_score,
           vulnerabilities.has_r2_backing, vulnerabilities.search_vector)
      IS DISTINCT FROM
          (EXCLUDED.published_date, EXCLUDED.last_modified_date, EXCLUDED.vuln_status,
           EXCLUDED.cvss_v3_score, EXCLUDED.cvss_v3_severity, EXCLUDED.cvss_v2_score,
           EXCLUDED.cvss_v2_severity, EXCLUDED.weaknesses, EXCLUDED.vendors,
           EXCLUDED.cvss_vector, EXCLUDED.exploitability_score, EXCLUDED.impact_score,
           EXCLUDED.has_r2_backing, EXCLUDED.search_vector)
  `);
}

export interface StoredCve {
    id: string;
    description: string;
    publishedDate: string;
    lastModifiedDate: string;
    vulnStatus: string;
    cvssV3Score: number | null;
    cvssV3Severity: string | null;
    cvssV2Score: number | null;
    cvssV2Severity: string | null;
    cvssVector: string | null;
    exploitabilityScore: number | null;
    impactScore: number | null;
    weaknesses: string[];
    vendors: string[];
    affectedProducts: { vendor: string; product: string; versions?: string[] }[];
    references: { url: string; source: string; tags: string[] }[];
}

// The record kept in R2 at cves/<id>.json, built from one NVD API 2.0 entry.
export function buildStoredCve(cve: any): StoredCve {
    const v3 = cve.metrics?.cvssMetricV31?.[0] ?? cve.metrics?.cvssMetricV30?.[0];
    const v2 = cve.metrics?.cvssMetricV2?.[0];

    const vendors = new Set<string>();
    const affectedProducts: StoredCve['affectedProducts'] = [];
    for (const config of cve.configurations ?? []) {
        for (const node of config.nodes ?? []) {
            for (const match of node.cpeMatch ?? []) {
                const parts = (match.criteria ?? '').split(':');
                if (parts.length < 5) continue;
                const [vendor, product, version] = [parts[3], parts[4], parts[5]];
                if (!vendor || vendor === '*') continue;
                vendors.add(vendor);
                if (!product || product === '*') continue;
                const existing = affectedProducts.find(p => p.vendor === vendor && p.product === product);
                if (!existing) {
                    affectedProducts.push({ vendor, product, versions: version && version !== '*' ? [version] : [] });
                } else if (version && version !== '*' && existing.versions && !existing.versions.includes(version) && existing.versions.length < 10) {
                    existing.versions.push(version);
                }
            }
        }
    }

    return {
        id: cve.id,
        description: cve.descriptions?.find((desc: any) => desc.lang === 'en')?.value || 'No description available',
        publishedDate: cve.published,
        lastModifiedDate: cve.lastModified,
        vulnStatus: cve.vulnStatus,
        cvssV3Score: v3?.cvssData.baseScore ?? null,
        cvssV3Severity: v3?.cvssData.baseSeverity ?? null,
        cvssV2Score: v2?.cvssData.baseScore ?? null,
        cvssV2Severity: v2?.baseSeverity ?? null,
        cvssVector: v3?.cvssData.vectorString ?? null,
        exploitabilityScore: v3?.exploitabilityScore ?? null,
        impactScore: v3?.impactScore ?? null,
        weaknesses: cve.weaknesses?.map((w: any) => w.description?.find((d: any) => d.lang === 'en')?.value).filter(Boolean) || [],
        vendors: Array.from(vendors),
        affectedProducts,
        references: cve.references?.map((ref: any) => ({ url: ref.url, source: ref.source || 'Unknown', tags: ref.tags || [] })) || [],
    };
}

export async function fetchAndStoreNvdCves(
    startDate: Date,
    endDate: Date,
    startIndex = 0,
    resultsPerPage = 1000,
    dateField: 'published' | 'modified' = 'published'
) {
    const db = getDb();
    if (!db) throw new Error('Database not initialized');

    const startDateStr = startDate.toISOString().split('T')[0];
    const endDateStr = endDate.toISOString().split('T')[0];
    const dateRange = dateField === 'modified'
        ? `lastModStartDate=${startDate.toISOString()}&lastModEndDate=${endDate.toISOString()}`
        : `pubStartDate=${startDateStr}T00:00:00.000&pubEndDate=${endDateStr}T23:59:59.999`;
    let uploadFailures = 0;
    let totalResults = 0;
    let processedCount = 0;
    let pageCount = 0;
    let hasMore = true;
    let currentStartIndex = startIndex;

    while (hasMore) {
        pageCount++;
        console.log(`[NVD Service] Fetching page ${pageCount} (startIndex: ${currentStartIndex}, dateRange: ${startDateStr} to ${endDateStr})...`);

        if (currentStartIndex > 0) {
            await new Promise(resolve => setTimeout(resolve, 2000));
        }

        const data = await fetchNvdJson(
            `https://services.nvd.nist.gov/rest/json/cves/2.0/?${dateRange}&resultsPerPage=${resultsPerPage}&startIndex=${currentStartIndex}`
        );
        const vulnerabilities = data.vulnerabilities || [];
        totalResults = data.totalResults || 0;

        console.log(`[NVD Service] Found ${vulnerabilities.length} CVEs (Total available: ${totalResults})`);

        if (vulnerabilities.length > 0) {
            const valuesChunks: any[] = [];
            const catalogEntries: CatalogEntry[] = [];
            const errors: string[] = [];
            const stored = dateField === 'modified'
                ? await getStoredLastModified(vulnerabilities.map((vuln: any) => vuln.cve.id))
                : null;

            for (const vuln of vulnerabilities) {
                try {
                    const cve = vuln.cve;
                    const cveId = cve.id;
                    if (stored) {
                        const storedLastModified = stored.get(cveId);
                        const isUnchanged = storedLastModified === cve.lastModified.slice(0, 23);
                        const isOutOfCoverage = storedLastModified === undefined && cve.published < COVERAGE_START;
                        if (isUnchanged) continue;
                        if (isOutOfCoverage) {
                            // Not in Postgres: keep its archive record in R2 current instead.
                            if (!(await uploadCveToR2(cveId, buildStoredCve(cve)))) uploadFailures++;
                            continue;
                        }
                    }

                    const fullData = buildStoredCve(cve);
                    const { description, cvssV3Score, cvssV3Severity, cvssV2Score, cvssV2Severity, cvssVector,
                        exploitabilityScore, impactScore, weaknesses, affectedProducts, references } = fullData;
                    const vendorsArray = fullData.vendors;
                    const weaknessesLiteral = '{' + weaknesses.map((w: string) => `"${w?.replace(/"/g, '\\"') || ''}"`).join(',') + '}';

                    // Search Vector Construction
                    const searchRef = references.map((r: any) => r.url).join(' ') || '';
                    const searchProd = affectedProducts.map(p => `${p.vendor} ${p.product}`).join(' ') || '';
                    const searchVector = `${cveId} ${description} ${searchProd}`.substring(0, 10000);

                    // Perform R2 Upload
                    if (!(await uploadCveToR2(cveId, fullData))) {
                        uploadFailures++;
                        continue;
                    }

                    catalogEntries.push({ cveId, products: affectedProducts.map(p => ({ vendor: p.vendor, product: p.product })) });
                    valuesChunks.push(sql`(${cveId}, ${cve.published}, ${cve.lastModified}, ${cve.vulnStatus}, ${cvssV3Score !== null ? String(cvssV3Score) : null}, ${cvssV3Severity}, ${cvssV2Score !== null ? String(cvssV2Score) : null}, ${cvssV2Severity}, ${weaknessesLiteral}::text[], ${JSON.stringify(vendorsArray)}::jsonb, ${cvssVector}, ${exploitabilityScore !== null ? String(exploitabilityScore) : null}, ${impactScore !== null ? String(impactScore) : null}, ${true}, ${searchVector})`);
                    processedCount++;

                } catch (err) {
                    errors.push(`Failed to parse ${vuln.cve?.id}: ${err}`);
                }
            }

            if (valuesChunks.length > 0) {
                const finalValues = valuesChunks.reduce((acc, chunk, i) => {
                    return i === 0 ? chunk : sql`${acc}, ${chunk}`;
                }, sql``);

                await upsertVulnerabilityRows(db, finalValues);
                // Vendor and product catalog (WHA-51), from the same CPE data.
                await upsertCatalog(db, catalogEntries);
            }
        }

        if (totalResults > 0 && (currentStartIndex + resultsPerPage < totalResults)) {
            currentStartIndex += resultsPerPage;
        } else {
            hasMore = false;
        }
    }

    if (uploadFailures > 0) {
        throw new Error(`${uploadFailures} CVE record(s) failed to upload to R2`);
    }
}


// --- The pre-2021 archive (WHA-49) ----------------------------------------------------------

export interface ArchiveDeps {
    fetchJson: (url: string) => Promise<any>;
    upload: (cveId: string, data: unknown) => Promise<boolean>;
    wait: (ms: number) => Promise<unknown>;
}

const defaultArchiveDeps: ArchiveDeps = { fetchJson: fetchNvdJson, upload: uploadCveToR2, wait };

// NVD allows 5 requests per 30 seconds without a key and 50 with one.
export const nvdPauseMs = () => (process.env.NVD_API_KEY ? 700 : 6500);

// Non-overlapping windows of at most 119 days (NVD allows 120) from start to end, both inclusive.
export function archiveWindows(start: string, end: string): { from: string; to: string }[] {
    const day = 86_400_000;
    const windows: { from: string; to: string }[] = [];
    for (let cursor = Date.parse(`${start}T00:00:00Z`); cursor <= Date.parse(`${end}T00:00:00Z`);) {
        const last = Math.min(cursor + 118 * day, Date.parse(`${end}T00:00:00Z`));
        windows.push({ from: new Date(cursor).toISOString().slice(0, 10), to: new Date(last).toISOString().slice(0, 10) });
        cursor = last + day;
    }
    return windows;
}

// Writes the full record of every CVE NVD published between two dates (inclusive) to R2 only.
// Safe to repeat: a record is just written again. With countOnly it asks NVD how many there are.
export async function archiveNvdWindow(
    from: string, to: string,
    options: { countOnly?: boolean; concurrency?: number; deps?: Partial<ArchiveDeps> } = {},
): Promise<{ total: number; uploaded: number; failed: number }> {
    const deps = { ...defaultArchiveDeps, ...options.deps };
    const range = `pubStartDate=${from}T00:00:00.000&pubEndDate=${to}T23:59:59.999`;
    const base = `https://services.nvd.nist.gov/rest/json/cves/2.0/?${range}`;
    if (options.countOnly) {
        const data = await deps.fetchJson(`${base}&resultsPerPage=1`);
        return { total: data.totalResults ?? 0, uploaded: 0, failed: 0 };
    }
    const perPage = 2000;
    let total = 0, uploaded = 0, failed = 0;
    for (let startIndex = 0; ; startIndex += perPage) {
        if (startIndex > 0) await deps.wait(nvdPauseMs());
        const data = await deps.fetchJson(`${base}&resultsPerPage=${perPage}&startIndex=${startIndex}`);
        total = data.totalResults ?? 0;
        const records = (data.vulnerabilities ?? []).map((v: any) => buildStoredCve(v.cve));
        const queue = [...records];
        await Promise.all(Array.from({ length: options.concurrency ?? 16 }, async () => {
            for (let next = queue.shift(); next; next = queue.shift()) {
                if (await deps.upload(next.id, next)) uploaded++; else failed++;
            }
        }));
        if (startIndex + perPage >= total) break;
    }
    return { total, uploaded, failed };
}
