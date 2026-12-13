// Refreshes the vendor and product CVE/KEV counts that /v1/vendors reads (WHA-61). Run by the
// hourly CVE workflow after the NVD and CVE List syncs.
import 'dotenv/config';
import { getDb } from '../server/db.js';
import { refreshProductCounts, refreshVendorCounts } from '../server/services/catalog-counts.js';

async function main() {
  const db = getDb() as any;
  let started = Date.now();
  const vendors = await refreshVendorCounts(db);
  console.log(`[catalog-counts] ${vendors} vendor rows changed in ${Date.now() - started} ms`);
  started = Date.now();
  const products = await refreshProductCounts(db);
  console.log(`[catalog-counts] ${products} product rows changed in ${Date.now() - started} ms`);
  process.exit(0);
}

main().catch(error => {
  console.error('[catalog-counts] failed', error);
  process.exit(1);
});
