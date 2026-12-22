import * as dotenv from 'dotenv';
import { readFileSync } from 'fs';
import { Pool } from '@neondatabase/serverless';

dotenv.config();

// Runs one of the projects migrations (WHA-83) on the database in DATABASE_URL:
//   npx tsx scripts/run-projects-migration.ts 024   before deploying the projects code
//   npx tsx scripts/run-projects-migration.ts 025   once that code is live
// The whole file runs in one transaction, so it applies completely or not at all. Both files are
// safe to rerun. The tables involved are small (follows and channels), so locks are brief;
// lock_timeout stops it rather than queue behind a long query.
const FILES: Record<string, string> = {
  '024': 'migrations/024_projects.sql',
  '025': 'migrations/025_projects_finalize.sql',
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
             to_regclass('public.idx_subscriptions_user_target') IS NOT NULL AS old_unique_index`);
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
