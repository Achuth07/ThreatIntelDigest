import * as dotenv from 'dotenv';
import { readFileSync } from 'fs';
import { Pool } from '@neondatabase/serverless';
import { drizzle } from 'drizzle-orm/neon-serverless';
import { recordDatasetSync } from '../server/services/dataset-status.js';

dotenv.config();

// Runs migrations/020_dataset_status.sql (WHA-65). Safe to rerun.
// The CWE catalogue is loaded by hand, not on a schedule, so it is recorded here once; every other
// dataset is recorded by its own job on its next run and shows as "unknown" until then.
async function main() {
  if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL environment variable is required');
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  try {
    const statements = readFileSync('migrations/020_dataset_status.sql', 'utf8')
      .split('\n').filter(line => !line.trim().startsWith('--')).join('\n')
      .split(';').map(s => s.trim()).filter(Boolean);
    for (const statement of statements) {
      const started = Date.now();
      await pool.query(statement);
      console.log(`${statement.split('\n')[0]}  (${Date.now() - started} ms)`);
    }
    await recordDatasetSync(drizzle(pool) as any, 'cwes');
    const { rows } = await pool.query('SELECT dataset, last_synced_at, record_count FROM dataset_status ORDER BY dataset');
    console.log(rows);
  } finally {
    await pool.end();
  }
}

main().catch(error => {
  console.error('dataset_status migration failed:', error);
  process.exit(1);
});
