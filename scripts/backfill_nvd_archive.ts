// Fills the CVE archive in R2 (WHA-49): the full record of every CVE NVD published before 2021,
// written to cves/<id>.json only. Nothing is written to Postgres, so the database stays small
// enough for Neon's Free plan; GET /v1/cves/{id} reads these records.
//
//   npx tsx scripts/backfill_nvd_archive.ts --count                      (asks NVD how many, writes nothing)
//   npx tsx scripts/backfill_nvd_archive.ts                              (1999-01-01 to 2020-12-31)
//   npx tsx scripts/backfill_nvd_archive.ts --from 2015-01-01 --to 2016-12-31
//
// Safe to stop and start again with a later --from: a record is just written again. Takes minutes
// with NVD_API_KEY set, about half an hour without. Needs the R2_* variables.
import 'dotenv/config';
import { COVERAGE_START, archiveNvdWindow, archiveWindows, nvdPauseMs } from '../server/services/nvd.js';

const arg = (name: string) => { const i = process.argv.indexOf(name); return i >= 0 ? process.argv[i + 1] : undefined; };
const day = 86_400_000;
const lastArchiveDay = new Date(Date.parse(`${COVERAGE_START}T00:00:00Z`) - day).toISOString().slice(0, 10);

async function main() {
  const from = arg('--from') ?? '1999-01-01';
  const to = arg('--to') ?? lastArchiveDay;
  if (to > lastArchiveDay) throw new Error(`--to must be ${lastArchiveDay} or earlier; ${COVERAGE_START} and later live in Postgres.`);
  const countOnly = process.argv.includes('--count');
  const windows = archiveWindows(from, to);
  console.log(`${countOnly ? 'Counting' : 'Archiving'} CVEs published ${from} to ${to} in ${windows.length} windows`);

  let total = 0, uploaded = 0, failed = 0;
  for (const [i, w] of windows.entries()) {
    if (i > 0) await new Promise(resolve => setTimeout(resolve, nvdPauseMs()));
    const result = await archiveNvdWindow(w.from, w.to, { countOnly });
    total += result.total; uploaded += result.uploaded; failed += result.failed;
    console.log(`[${i + 1}/${windows.length}] ${w.from} to ${w.to}: ${result.total} CVEs${countOnly ? '' : `, ${result.uploaded} written, ${result.failed} failed`}`);
  }
  console.log(`Done: ${total} CVEs${countOnly ? '' : `, ${uploaded} written to R2, ${failed} failed`}`);
  if (failed) { console.error('Some records failed. Run again from the first failing window with --from.'); process.exit(1); }
}

main().catch(error => { console.error(error); process.exit(1); });
