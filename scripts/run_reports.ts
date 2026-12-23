import * as dotenv from 'dotenv';
import { getDb } from '../server/db.js';
import { runReports } from '../server/reports/run.js';
import { Summarizer } from '../server/reports/summary.js';

dotenv.config();

// Makes the project reports that are due (WHA-90) and queues their messages. Run hourly after the
// CVE sync, before scripts/run_alerts.ts, which sends them. Needs DATABASE_URL. GROQ_API is optional:
// without it, or once its free quota is used up, summaries have the report's facts and no prose.
const SITE_URL = process.env.PUBLIC_SITE_URL ?? 'https://www.whatcyber.com';

async function main() {
  const summarizer = new Summarizer(process.env.GROQ_API);
  const run = await runReports(getDb() as any, SITE_URL, summarizer);
  console.log(`${run.made} reports made, ${run.messages} messages queued, ${run.failed} failed; ${summarizer.requests} Groq requests${summarizer.stopped ? ` (stopped: ${summarizer.stopped})` : ''}`);
  if (run.failed) process.exitCode = 1;
}

main().then(() => process.exit()).catch(error => {
  console.error('report run failed:', error);
  process.exit(1);
});
