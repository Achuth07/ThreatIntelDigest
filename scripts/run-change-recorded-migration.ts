// Runs migrations/018_change_event_recorded_at.sql (WHA-67): npx tsx scripts/run-change-recorded-migration.ts
import 'dotenv/config';
import { readFileSync } from 'node:fs';
import { Pool, neonConfig } from '@neondatabase/serverless';
import ws from 'ws';

neonConfig.webSocketConstructor = ws;

async function main() {
  if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL environment variable is required');
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  const statements = readFileSync('migrations/018_change_event_recorded_at.sql', 'utf8')
    .split('\n').filter(line => !line.trim().startsWith('--')).join('\n')
    .split(';').map(statement => statement.trim()).filter(Boolean);
  for (const statement of statements) {
    const started = Date.now();
    console.log(`Running: ${statement.split('\n')[0]}`);
    await pool.query(statement);
    console.log(`  done in ${((Date.now() - started) / 1000).toFixed(1)}s`);
  }
  const { rows: [check] } = await pool.query(`
    SELECT count(*)::int AS events, min(recorded_at) AS recorded_from,
           pg_size_pretty(pg_relation_size('idx_cve_change_events_recorded')) AS index_size,
           pg_size_pretty(pg_relation_size('cve_change_events')) AS table_size,
           pg_size_pretty(pg_database_size(current_database())) AS database_size
    FROM cve_change_events`);
  console.log(check);
  await pool.end();
}

main().catch(error => { console.error('Migration 018 failed:', error); process.exit(1); });
