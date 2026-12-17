import 'dotenv/config';
import { sql } from 'drizzle-orm';
import { getDb } from '../server/db.js';
import { ARTICLE_EXCERPT_MAX, shortSummary } from '../server/api-v1/lib/text.js';
import { relinkArticleActors } from '../server/services/actor-news.js';
import { extractCveMentions, linkArticleCves } from '../server/services/article-cves.js';

// Cuts stored article summaries to a short excerpt. Feeds sometimes send the whole post, and it was
// stored in full. CVE and threat actor links are refreshed from the full text first, because it is
// gone afterwards. Prints the plan by default; pass --apply to write it. Safe to rerun.
const apply = process.argv.includes('--apply');
const db = getDb();

const { rows } = await db.execute(sql`
  SELECT id, url, title, summary, source, published_at FROM articles WHERE length(summary) > ${ARTICLE_EXCERPT_MAX} ORDER BY length(summary) DESC`) as { rows: any[] };
const before = rows.reduce((n, row) => n + row.summary.length, 0);
const after = rows.reduce((n, row) => n + (shortSummary(row.summary, ARTICLE_EXCERPT_MAX)?.length ?? 0), 0);
console.log(`${rows.length} summaries over ${ARTICLE_EXCERPT_MAX} characters: ${before.toLocaleString('en')} characters now, ${after.toLocaleString('en')} after.`);

if (!apply) {
  console.log('Dry run: nothing was saved. Pass --apply to save.');
} else {
  console.log('Actor links:', await relinkArticleActors(db as any));
  let newCveLinks = 0;
  for (const row of rows) newCveLinks += await linkArticleCves(db as any, { id: row.id, url: row.url, title: row.title, source: row.source, publishedAt: row.published_at }, extractCveMentions({ title: row.title, summary: row.summary }));
  console.log(`CVE links added: ${newCveLinks}`);
  for (const row of rows) await db.execute(sql`UPDATE articles SET summary = ${shortSummary(row.summary, ARTICLE_EXCERPT_MAX)} WHERE id = ${row.id}::uuid`);
  console.log(`Shortened ${rows.length} summaries.`);
}
process.exit(0);
