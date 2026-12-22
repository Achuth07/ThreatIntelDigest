import * as dotenv from 'dotenv';
import { readFileSync } from 'fs';
import { Pool } from '@neondatabase/serverless';

dotenv.config();

// Runs migrations/026_alert_engine.sql (WHA-82). Every statement is IF NOT EXISTS, so it is
// safe to rerun. It adds one column with a constant default to a small table, which does not rewrite it.
async function main() {
  if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL environment variable is required');
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  const client = await pool.connect();
  const statements = readFileSync('migrations/026_alert_engine.sql', 'utf8')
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
      SELECT to_regclass('public.alert_state') IS NOT NULL AS state_table,
             to_regclass('public.alert_sent') IS NOT NULL AS sent_table, to_regclass('public.alert_settings') IS NOT NULL AS settings_table`);
    console.log(rows[0]);
  } finally {
    client.release();
    await pool.end();
  }
}

main().catch(error => {
  console.error('alert engine migration failed:', error);
  process.exit(1);
});
