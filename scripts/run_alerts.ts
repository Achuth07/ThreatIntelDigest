import * as dotenv from 'dotenv';
import { sql } from 'drizzle-orm';
import { getDb } from '../server/db.js';
import { ALERTS_OPEN } from '../shared/alerts.js';
import { queueAlerts } from '../server/notifications/alerts.js';
import { encryptionConfigured } from '../server/notifications/crypto.js';
import { failInterrupted, processDueRetries, pruneOldDeliveries, syncAccountEmail } from '../server/notifications/service.js';

dotenv.config();

// The alert engine (WHA-82), run after the CVE sync and after the news fetch, when the database is
// awake anyway: queues alerts for everything new, sends them, and retries earlier failures (WHA-81).
// Needs DATABASE_URL, NOTIFICATION_ENCRYPTION_KEY and RESEND_API_KEY.
const SITE_URL = process.env.PUBLIC_SITE_URL ?? 'https://www.whatcyber.com';
const BATCH = 25;

async function send(db: any) {
  let attempted = 0, delivered = 0;
  // The limit only stops a runaway loop: 100 batches is 2,500 messages.
  for (let batch = 0; batch < 100; batch++) {
    const result = await processDueRetries(db, SITE_URL, BATCH);
    attempted += result.attempted;
    delivered += result.delivered;
    if (result.attempted < BATCH) break;
  }
  return { attempted, delivered };
}

async function main() {
  // Checked first: the engine would otherwise mark events as handled that nothing could send.
  if (!encryptionConfigured()) throw new Error('NOTIFICATION_ENCRYPTION_KEY is missing or invalid');
  if (!process.env.RESEND_API_KEY) throw new Error('RESEND_API_KEY is missing');
  const db = getDb() as any;

  if (ALERTS_OPEN) {
    // People who turned the switch on before it did anything have no channel behind it yet.
    const { rows } = await db.execute(sql`
      SELECT p.user_id FROM user_preferences p WHERE p.email_watchlist_alerts
        AND NOT EXISTS (SELECT 1 FROM notification_channels c WHERE c.user_id = p.user_id AND c.is_account_email)`);
    for (const row of rows) {
      await syncAccountEmail(db, row.user_id, true, SITE_URL).catch(error => console.error(`could not set up email alerts for user ${row.user_id}:`, error));
    }
  }

  const run = await queueAlerts(db, SITE_URL);
  console.log(run.initialised ? 'first run: alerts start from now' : `${run.events} new events, ${run.alerts} alerts in ${run.messages} messages`);

  const sent = await send(db);
  console.log(`attempted ${sent.attempted} deliveries, ${sent.delivered} delivered`);
  // Runs are hours apart, so give a brief failure (a rate limit, a restart) one more try now.
  if (sent.attempted > sent.delivered) {
    await new Promise(done => setTimeout(done, 65_000));
    const again = await send(db);
    console.log(`retried ${again.attempted}, ${again.delivered} delivered`);
  }
  console.log(`${await failInterrupted(db)} interrupted, ${await pruneOldDeliveries(db)} old records pruned`);
}

main().then(() => process.exit(0)).catch(error => {
  console.error('alert run failed:', error);
  process.exit(1);
});
