// Refreshes the vendor and product CVE/KEV counts that /v1/vendors reads (WHA-61). Run by the
// hourly CVE workflow after the NVD and CVE List syncs.
import 'dotenv/config';
import { getDb } from '../server/db.js';
import { findUnresolvedCwes, refreshCweCounts, refreshProductCounts, refreshVendorCounts } from '../server/services/catalog-counts.js';

async function main() {
  const db = getDb() as any;
  let started = Date.now();
  const vendors = await refreshVendorCounts(db);
  console.log(`[catalog-counts] ${vendors} vendor rows changed in ${Date.now() - started} ms`);
  started = Date.now();
  const products = await refreshProductCounts(db);
  console.log(`[catalog-counts] ${products} product rows changed in ${Date.now() - started} ms`);
  started = Date.now();
  const cwes = await refreshCweCounts(db);
  console.log(`[catalog-counts] ${cwes} CWE rows changed in ${Date.now() - started} ms`);
  // Data-quality check (WHA-60): CWE ids on stored CVEs that the catalog cannot resolve.
  const unresolved = await findUnresolvedCwes(db);
  if (unresolved.length) {
    console.warn(`[catalog-counts] ${unresolved.length} CWE ids used by CVEs are not in the catalog: ${unresolved.slice(0, 20).map(u => `${u.id} (${u.cve_count})`).join(', ')}`);
  } else {
    console.log('[catalog-counts] every CWE id used by a CVE resolves in the catalog');
  }
  process.exit(0);
}

main().catch(error => {
  console.error('[catalog-counts] failed', error);
  process.exit(1);
});
