import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { setDbForTests } from '../../server/db.js';
import { SEED_SQL } from './seed.js';
import { r2 } from './r2.js';

// One in-memory Postgres per test file, built from tests/fixtures/schema.sql (production's
// structure, see scripts/dump-test-schema.ts) and the seed in seed.ts.

const SCHEMA_SQL = readFileSync(path.resolve(__dirname, '../fixtures/schema.sql'), 'utf8');

// Migrations not yet in the production dump. They use IF NOT EXISTS, so they are harmless once
// npm run test:schema has picked them up; remove them from this list then.
const PENDING_MIGRATIONS = ['018_change_event_recorded_at.sql', '019_api_usage.sql', '020_dataset_status.sql', '021_notification_channels.sql', '022_cwe_catalog.sql', '023_subscriptions.sql', '024_projects.sql', '025_projects_finalize.sql', '026_alert_engine.sql', '027_organizations.sql', '028_organizations_finalize.sql', '029_api_terms.sql', '030_reports.sql', '031_mfa.sql', '032_cve_trackers.sql', '033_automations.sql']
  .map(name => readFileSync(path.resolve(__dirname, '../../migrations', name), 'utf8'));

export async function createTestDb() {
  const pg = new PGlite();
  await pg.exec(SCHEMA_SQL);
  // Site tables that the API's schema dump leaves out, used by alerts (WHA-82).
  await pg.exec(`CREATE TABLE watchlist_items (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id integer NOT NULL REFERENCES users(id) ON DELETE CASCADE, keyword text NOT NULL, created_at timestamp DEFAULT now());
    CREATE TABLE user_preferences (id serial PRIMARY KEY, user_id integer NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE, email_watchlist_alerts boolean DEFAULT false);`);
  for (const migration of PENDING_MIGRATIONS) await pg.exec(migration);
  await pg.exec(SEED_SQL);
  // Fills pg_class.reltuples, which the unfiltered list count reads.
  await pg.exec('ANALYZE');
  const db = drizzle(pg);
  setDbForTests(db);
  return { pg, db };
}

// Registers the hooks for a test file: a fresh database before the file, empty rate-limit
// counters and fake R2 before each test, and cleanup after.
export function useTestDb() {
  const handle = {} as Awaited<ReturnType<typeof createTestDb>>;
  beforeAll(async () => { Object.assign(handle, await createTestDb()); });
  beforeEach(async () => {
    await handle.pg.exec('TRUNCATE automation_results, automation_executions, automations, automation_state, cve_tracker_events, cve_trackers, api_rate_limits, api_usage_daily, dataset_status, notification_deliveries, notification_channels, subscriptions, project_memberships, reports, report_schedules, user_mfa, projects, invitations, memberships, alert_state, alert_sent, alert_settings, watchlist_items, user_preferences');
    // api_keys refers to organizations, and keys made in beforeAll must survive: delete rather than truncate.
    await handle.pg.exec('DELETE FROM organizations');
    r2.reset();
  });
  afterAll(async () => {
    setDbForTests(null);
    await handle.pg.close();
  });
  return handle;
}
