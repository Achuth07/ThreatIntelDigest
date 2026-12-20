// Loads MITRE's full CWE list into cwe_categories (WHA-60): every weakness and category, deprecated
// ones included, with abstraction, status and parents, plus NVD's two placeholder ids. Safe to
// run again; rows are rewritten only when something changed. Run it when MITRE publishes a new
// CWE release (a few times a year), then refresh the counts:
//   npx tsx scripts/ingest_cwe_catalog.ts
//   npx tsx scripts/refresh_catalog_counts.ts
// Needs `unzip` on the PATH. ingest_attack_types.py still sets the groups (`category`) for the
// entries in CWE View 1000; this script leaves those alone.
import 'dotenv/config';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { sql } from 'drizzle-orm';
import { getDb } from '../server/db.js';
import { parseCweXml, upsertCatalog } from '../server/services/cwe-catalog.js';
import { findUnresolvedCwes, refreshCweCounts } from '../server/services/catalog-counts.js';

const URL = 'https://cwe.mitre.org/data/xml/cwec_latest.xml.zip';

async function main() {
  const dir = mkdtempSync(path.join(tmpdir(), 'cwe-'));
  try {
    const res = await fetch(URL, { headers: { 'User-Agent': 'WhatCyber CWE catalog loader (+https://www.whatcyber.com)' } });
    if (!res.ok) throw new Error(`MITRE returned ${res.status} for ${URL}`);
    const zip = path.join(dir, 'cwec.zip');
    writeFileSync(zip, Buffer.from(await res.arrayBuffer()));
    execFileSync('unzip', ['-q', zip, '-d', dir]);
    const file = readdirSync(dir).find(name => name.endsWith('.xml'));
    if (!file) throw new Error('The CWE download held no XML file.');
    const entries = parseCweXml(readFileSync(path.join(dir, file), 'utf8'));
    console.log(`[cwe] parsed ${entries.length} entries from ${file}`);

    const db = getDb() as any;
    console.log(`[cwe] ${await upsertCatalog(db, entries)} catalog rows written`);
    console.log(`[cwe] ${await refreshCweCounts(db)} CWE count rows changed`);
    // Freshness for GET /v1/status.
    await db.execute(sql`
      INSERT INTO dataset_status (dataset, last_synced_at, last_attempt_at, last_error, record_count, updated_at)
      SELECT 'cwes', now(), now(), NULL, count(*), now() FROM cwe_categories
      ON CONFLICT (dataset) DO UPDATE SET last_synced_at = now(), last_attempt_at = now(),
        last_error = NULL, record_count = EXCLUDED.record_count, updated_at = now()
    `);
    const unresolved = await findUnresolvedCwes(db);
    console.log(unresolved.length
      ? `[cwe] ${unresolved.length} CWE ids used by CVEs are still not in the catalog: ${unresolved.map(u => `${u.id} (${u.cve_count})`).join(', ')}`
      : '[cwe] every CWE id used by a CVE resolves in the catalog');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  process.exit(0);
}

main().catch(error => {
  console.error('[cwe] failed', error);
  process.exit(1);
});
