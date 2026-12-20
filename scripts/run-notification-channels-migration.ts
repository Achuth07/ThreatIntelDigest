import * as dotenv from 'dotenv';
import { readFileSync } from 'fs';
import { Pool } from '@neondatabase/serverless';

dotenv.config();

// Runs migrations/021_notification_channels.sql (WHA-81). Every statement is IF NOT EXISTS, so it is
// safe to rerun. It only creates two new, empty tables, so it locks nothing in use.
async function main() {
  if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL environment variable is required');
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  const client = await pool.connect();
  const statements = readFileSync('migrations/021_notification_channels.sql', 'utf8')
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
      SELECT to_regclass('public.notification_channels') IS NOT NULL AS channels_table,
             to_regclass('public.notification_deliveries') IS NOT NULL AS deliveries_table`);
    console.log(rows[0]);
  } finally {
    client.release();
    await pool.end();
  }
}

main().catch(error => {
  console.error('notification channels migration failed:', error);
  process.exit(1);
});
