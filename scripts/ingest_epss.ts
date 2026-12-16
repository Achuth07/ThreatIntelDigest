import * as dotenv from 'dotenv';
import { ingestEpss } from '../server/services/epss.js';
import { getDb } from '../server/db.js';
import { recordDatasetFailure, safely } from '../server/services/dataset-status.js';

dotenv.config();

ingestEpss({ force: process.argv.includes('--force') })
  .then(() => process.exit(0))
  .catch(async error => {
    console.error('EPSS ingest failed:', error);
    await safely(recordDatasetFailure(getDb() as any, 'epss', error), 'EPSS failure');
    process.exit(1);
  });
