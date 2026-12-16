import * as dotenv from 'dotenv';
import { neon } from '@neondatabase/serverless';

dotenv.config();

// Writes every shared file the CVE pages read from R2 (server/services/cve-page-data.ts). The daily
// and six-hourly jobs keep them current; run this once to create them, or to repair them.
//   npx tsx scripts/publish_cve_page_data.ts [kev] [epss] [news] [hubs]
async function main() {
  const data = await import('../server/services/cve-page-data.js');
  const only = process.argv.slice(2);
  const wanted = (part: string) => only.length === 0 || only.includes(part);

  if (wanted('kev')) {
    const response = await fetch('https://www.cisa.gov/sites/default/files/feeds/known_exploited_vulnerabilities.json');
    if (!response.ok) throw new Error(`CISA KEV download failed: ${response.status}`);
    console.log('KEV entries:', await data.publishKev((await response.json()).vulnerabilities));
  }
  if (wanted('epss')) {
    const { downloadEpssFile } = await import('../server/services/epss.js');
    console.log('EPSS files written:', await data.publishEpss(await downloadEpssFile()));
  }
  if (wanted('news')) {
    const { getDb } = await import('../server/db.js');
    console.log('News articles:', await data.publishCveNews(getDb() as any));
  }
  if (wanted('hubs')) {
    const { getCweIndex, getVendorIndex } = await import('../server/services/hub-data.js');
    const query = neon(process.env.DATABASE_URL!) as any;
    await data.publishHubs(await getVendorIndex(query), await getCweIndex(query));
    console.log('Hub lists written');
  }
}

main().then(() => process.exit(0), error => {
  console.error('Publishing CVE page data failed:', error);
  process.exit(1);
});
