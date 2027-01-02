import * as dotenv from 'dotenv';
import { neon } from '@neondatabase/serverless';
import { fetchAndStoreNvdCves, splitNvdWindows } from '../server/services/nvd.js';
import { syncNvdHistory } from '../server/services/nvd-history.js';
import { getNvdSyncState, saveNvdSyncState } from '../server/services/r2.js';
import { CHANGE_EVENT_RETENTION_DAYS, pruneChangeEvents } from '../server/services/cve-change-events.js';
import { rebuildKevProductMap } from '../server/services/catalog.js';
import { getDb } from '../server/db.js';
import { publishSafely } from '../server/services/cve-page-data.js';
import { publishLatestCves } from '../server/services/page-snapshots.js';
import { publishFeeds } from '../server/services/public-feeds.js';
import { publishCveSitemaps } from '../server/services/sitemap.js';
import { recordDatasetFailure, recordDatasetSync, safely } from '../server/services/dataset-status.js';

dotenv.config();

const DEFAULT_LOOKBACK_DAYS = 2;
// NVD occasionally returns a short result with a 200. Re-reading recent hours lets later runs fill the gap.
const OVERLAP_MS = 6 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

function parseDays(args: string[]): number | null {
  const index = args.indexOf('--days');
  if (index === -1) return null;
  const days = Number(args[index + 1]);
  if (!Number.isInteger(days) || days < 1) {
    throw new Error('--days must be a positive whole number');
  }
  return days;
}

async function main() {
  const args = process.argv.slice(2);
  const days = parseDays(args);
  // --events-only fills cve_change_events without touching R2 (backfill, WHA-56). Implies --history-only.
  const eventsOnly = args.includes('--events-only');
  const historyOnly = eventsOnly || args.includes('--history-only');
  const end = new Date();

  const state = await getNvdSyncState();
  const watermark = state
    ? new Date(state.lastSyncedAt).getTime() - OVERLAP_MS
    : end.getTime() - DEFAULT_LOOKBACK_DAYS * DAY_MS;
  // A manual --days run reaches further back, but never leaves a gap after the watermark.
  const start = new Date(days === null ? watermark : Math.min(watermark, end.getTime() - days * DAY_MS));

  console.log(`Syncing NVD changes from ${start.toISOString()} to ${end.toISOString()}`);
  for (const window of splitNvdWindows(start, end)) {
    if (!historyOnly) {
      // CVEs go first: history is only kept for CVEs we store, including brand new ones.
      await fetchAndStoreNvdCves(window.start, window.end, 0, 1000, 'modified');
    }
    await syncNvdHistory(window.start, window.end, { eventsOnly });
  }

  if (!historyOnly) {
    await saveNvdSyncState({ lastSyncedAt: end.toISOString() });
  }

  // Keeps cve_change_events to its 90-day window; full history stays in R2.
  const pruned = await pruneChangeEvents(getDb());
  if (pruned > 0) console.log(`Removed ${pruned} change events older than ${CHANGE_EVENT_RETENTION_DAYS} days`);

  // New KEV entries and new CPE data change which catalog product each KEV name maps to (WHA-51).
  const kev = await rebuildKevProductMap(getDb() as any);
  console.log(`KEV product map: ${kev.mapped} of ${kev.entries} entries mapped, ${kev.unmapped.length} unmatched names`);
  // Freshness for GET /v1/status (WHA-65). History-only backfills do not refresh CVEs, so skip them.
  if (!historyOnly) await safely(recordDatasetSync(getDb() as any, 'cves'), 'CVE sync');
  // /cve, the public feeds and the CVE sitemaps are read from R2. Backfills add no new CVEs.
  if (!historyOnly) {
    const query = neon(process.env.DATABASE_URL!) as any;
    await publishSafely('latest CVEs', () => publishLatestCves(query));
    await publishSafely('feeds', () => publishFeeds(query));
    await publishSafely('CVE sitemaps', () => publishCveSitemaps(query));
  }
  console.log('NVD sync complete.');
  process.exit(0);
}

main().catch(async error => {
  console.error('NVD sync failed:', error);
  const backfill = process.argv.includes('--history-only') || process.argv.includes('--events-only');
  if (!backfill) await safely(recordDatasetFailure(getDb() as any, 'cves', error), 'CVE sync failure');
  process.exit(1);
});
