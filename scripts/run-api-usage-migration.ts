import * as dotenv from 'dotenv';
import { readFileSync } from 'fs';
import { Pool } from '@neondatabase/serverless';

dotenv.config();

// Runs migrations/019_api_usage.sql (WHA-47). Every statement is IF NOT EXISTS, so it is safe to rerun.
// lock_timeout keeps the api_keys ALTER from queueing behind, and then blocking, live key lookups.
async function main() {
  if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL environment variable is required');
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  const client = await pool.connect();
  const statements = readFileSync('migrations/019_api_usage.sql', 'utf8')
    .split('\n')
    .filter(line => !line.trim().startsWith('--'))
    .join('\n')
    .split(';')
    .map(statement => statement.trim())
    .filter(Boolean);

  try {
    await client.query(`SET lock_timeout = '5s'`);
    for (const statement of statements) {
      const started = Date.now();
      await client.query(statement);
      console.log(`${statement.split('\n')[0]}  (${Date.now() - started} ms)`);
    }
    const { rows } = await client.query(`
      SELECT to_regclass('public.api_usage_daily') IS NOT NULL AS usage_table,
             to_regclass('public.api_user_suspensions') IS NOT NULL AS suspensions_table,
             EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'api_keys' AND column_name = 'suspended_at') AS suspended_column`);
    console.log(rows[0]);
  } finally {
    client.release();
    await pool.end();
  }
}

main().catch(error => {
  console.error('api usage migration failed:', error);
  process.exit(1);
});
