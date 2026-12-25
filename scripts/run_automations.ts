import * as dotenv from 'dotenv';
import { getDb } from '../server/db.js';
import { runAutomations } from '../server/automations/engine.js';

dotenv.config();

// Runs the when-if-then automations (WHA-95) on what is new since the last run, and queues their
// messages. Run after each CVE sync, before scripts/run_alerts.ts, which sends them. Needs DATABASE_URL.
const SITE_URL = process.env.PUBLIC_SITE_URL ?? 'https://www.whatcyber.com';

async function main() {
  const run = await runAutomations(getDb() as any, SITE_URL);
  console.log(run.initialised
    ? 'first run: automations start from now'
    : `${run.automations} automations, ${run.events} new events, ${run.matches} matches, ${run.messages} messages queued`);
}

main().then(() => process.exit(0)).catch(error => {
  console.error('automation run failed:', error);
  process.exit(1);
});
