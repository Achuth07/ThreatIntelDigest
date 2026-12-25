import * as dotenv from 'dotenv';
import { readFileSync } from 'fs';
import { Pool } from '@neondatabase/serverless';

dotenv.config();

// Runs one of the projects (WHA-83) or organizations (WHA-87) migrations on the database in DATABASE_URL:
//   npx tsx scripts/run-projects-migration.ts 024   before deploying the projects code
//   npx tsx scripts/run-projects-migration.ts 025   once that code is live
//   npx tsx scripts/run-projects-migration.ts 027   before deploying the organizations code
//   npx tsx scripts/run-projects-migration.ts 028   once that code is live
//   npx tsx scripts/run-projects-migration.ts 030   before deploying project reports (WHA-90)
//   npx tsx scripts/run-projects-migration.ts 031   before deploying multi-factor sign-in (WHA-86)
//   npx tsx scripts/run-projects-migration.ts 032   before deploying the CVE tracker (WHA-88)
//   npx tsx scripts/run-projects-migration.ts 033   before deploying automations (WHA-95)
// The whole file runs in one transaction, so it applies completely or not at all. Both files are
// safe to rerun. The tables involved are small (follows and channels), so locks are brief;
// lock_timeout stops it rather than queue behind a long query.
const FILES: Record<string, string> = {
  '024': 'migrations/024_projects.sql',
  '025': 'migrations/025_projects_finalize.sql',
  '027': 'migrations/027_organizations.sql',
  '028': 'migrations/028_organizations_finalize.sql',
  '030': 'migrations/030_reports.sql',
  '031': 'migrations/031_mfa.sql',
  '032': 'migrations/032_cve_trackers.sql',
  '033': 'migrations/033_automations.sql',
};

async function main() {
  const file = FILES[process.argv[2] ?? ''];
  if (!file) throw new Error(`Say which migration to run: ${Object.keys(FILES).join(' or ')}`);
  if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL environment variable is required');
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  const client = await pool.connect();
  try {
    const started = Date.now();
    await client.query(`SET lock_timeout = '5s'`);
    await client.query('BEGIN');
    try {
      await client.query(readFileSync(file, 'utf8'));
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    }
    console.log(`${file} applied in ${Date.now() - started} ms`);
    const { rows } = await client.query(`
      SELECT (SELECT count(*) FROM projects)::int AS projects,
             (SELECT count(*) FROM subscriptions)::int AS follows,
             (SELECT count(*) FROM subscriptions WHERE project_id IS NULL)::int AS follows_without_project,
             (SELECT count(*) FROM notification_channels)::int AS channels,
             (SELECT count(*) FROM notification_channels WHERE project_id IS NULL)::int AS channels_without_project,
             (SELECT is_nullable FROM information_schema.columns WHERE table_name = 'subscriptions' AND column_name = 'project_id') AS project_id_nullable,
             to_regclass('public.idx_subscriptions_user_target') IS NOT NULL AS old_unique_index,
             to_regclass('public.organizations') IS NOT NULL AS organizations_table,
             to_regclass('public.reports') IS NOT NULL AS reports_table,
             to_regclass('public.cve_trackers') IS NOT NULL AS trackers_table,
             to_regclass('public.cve_tracker_events') IS NOT NULL AS tracker_events_table,
             to_regclass('public.user_mfa') IS NOT NULL AS user_mfa_table`);
    if (rows[0].organizations_table) {
      const { rows: orgs } = await client.query(`
        SELECT (SELECT count(*) FROM organizations)::int AS organizations,
               (SELECT count(*) FROM organizations WHERE personal_user_id IS NOT NULL)::int AS personal_organizations,
               (SELECT count(*) FROM memberships)::int AS memberships,
               (SELECT count(*) FROM projects WHERE organization_id IS NULL)::int AS projects_without_organization,
               (SELECT is_nullable FROM information_schema.columns WHERE table_name = 'projects' AND column_name = 'organization_id') AS organization_id_nullable,
               to_regproc('public.projects_fill_organization') IS NOT NULL AS fill_trigger`);
      Object.assign(rows[0], orgs[0]);
    }
    console.log(rows[0]);
  } finally {
    client.release();
    await pool.end();
  }
}

main().catch(error => {
  console.error('projects migration failed:', error);
  process.exit(1);
});
