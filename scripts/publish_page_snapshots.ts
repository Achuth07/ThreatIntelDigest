// Writes the files that the vendor, weakness, product, threat actor, report and list pages read from R2
// (server/services/page-snapshots.ts). The scheduled jobs keep them current; run this to create or repair them.
process.env.TZ = 'UTC'; // timestamps in the database have no zone and hold UTC
import 'dotenv/config';
import { neon } from '@neondatabase/serverless';
import { getDb } from '../server/db.js';
import { publishDashboard } from '../server/services/dashboard.js';
import { publishFeedLists, publishLatestCves, publishPages } from '../server/services/page-snapshots.js';

async function main() {
  if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is not set');
  const query = neon(process.env.DATABASE_URL) as any;
  console.log('Latest CVEs:', await publishLatestCves(query));
  console.log('Latest articles:', await publishFeedLists(query));
  console.log('Dashboard:', (await publishDashboard(getDb() as any)).generatedAt);
  const result = await publishPages(query);
  console.log(`Pages: ${result.pages} written, ${result.failed.length} failed`);
  if (result.failed.length) process.exit(1);
}

main().then(() => process.exit(0), error => {
  console.error('Publishing page snapshots failed:', error);
  process.exit(1);
});
