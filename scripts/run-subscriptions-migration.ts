import * as dotenv from 'dotenv';
import { readFileSync } from 'fs';
import { Pool } from '@neondatabase/serverless';

dotenv.config();

// Runs migrations/023_subscriptions.sql (WHA-80). Every statement is IF NOT EXISTS, so it is
// safe to rerun. It only creates one new, empty table, so it locks nothing in use.
async function main() {
  if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL environment variable is required');
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  const client = await pool.connect();
  const statements = readFileSync('migrations/023_subscriptions.sql', 'utf8')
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
      SELECT to_regclass('public.subscriptions') IS NOT NULL AS subscriptions_table`);
    console.log(rows[0]);
  } finally {
    client.release();
    await pool.end();
  }
}

main().catch(error => {
  console.error('subscriptions migration failed:', error);
  process.exit(1);
});
