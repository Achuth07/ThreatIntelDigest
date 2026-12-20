import * as dotenv from 'dotenv';
import { getDb } from '../server/db.js';
import { processDueRetries, pruneOldDeliveries } from '../server/notifications/service.js';

dotenv.config();

// Retries alert deliveries that failed for a temporary reason, and deletes delivery records older
// than 30 days (WHA-81). Runs in the hourly CVE workflow, which already wakes the database, so it
// adds no awake time. The alert engine (WHA-82) should also call processDueRetries() when it runs.
// Needs DATABASE_URL, NOTIFICATION_ENCRYPTION_KEY and RESEND_API_KEY.
const SITE_URL = process.env.PUBLIC_SITE_URL ?? 'https://www.whatcyber.com';

async function main() {
  const db = getDb();
  let total = { attempted: 0, delivered: 0 };
  // At most 4 batches of 25 a run, so one bad hour cannot hold the workflow for long.
  for (let batch = 0; batch < 4; batch++) {
    const result = await processDueRetries(db, SITE_URL);
    total = { attempted: total.attempted + result.attempted, delivered: total.delivered + result.delivered };
    if (result.attempted < 25) break;
  }
  const pruned = await pruneOldDeliveries(db);
  console.log(`retried ${total.attempted} deliveries, ${total.delivered} delivered; pruned ${pruned} old records`);
}

main().then(() => process.exit(0)).catch(error => {
  console.error('notification retries failed:', error);
  process.exit(1);
});
