import 'dotenv/config';
import { Pool } from '@neondatabase/serverless';

// Repairs the news sources that stopped working (December 2026). Prints the plan by default; pass
// --apply to write it. Safe to rerun. Nothing is deleted: retired sources are set inactive, and
// people's follows stay, so any of them can be switched back on.

// [current URL, new URL, new name]
const MOVED: [string, string, string?][] = [
  ['https://cloud.google.com/blog/topics/threat-intelligence/rss.xml', 'https://cloudblog.withgoogle.com/topics/threat-intelligence/rss/'],
  ['http://feeds.feedburner.com/fortinet/blog/threat-research', 'https://feeds.fortinet.com/fortinet/blog/threat-research'],
  ['http://feeds.trendmicro.com/TrendMicroSimplySecurity', 'https://feeds.feedburner.com/TrendMicroResearch'],
  ['https://www.virusbulletin.com/rss', 'https://virusbulletin.com/rss'],
  ['https://malware.news/c/malware-analysis/6.rss', 'https://malware.news/c/malwareanalysis/10.rss'],
  ['https://www.ncsc.gov.uk/collection/threat-reports/rss', 'https://www.ncsc.gov.uk/api/1/services/v1/all-rss-feed.xml', 'NCSC (UK)'],
  // AT&T Cybersecurity became LevelBlue.
  ['https://cybersecurity.att.com/site/blog-all-rss', 'https://www.levelblue.com/blogs/levelblue-blog/rss.xml', 'LevelBlue (formerly AT&T Cybersecurity)'],
  // CIO's security feed now carries general IT news. CSO Online is the same publisher's security title.
  ['https://www.cio.com/category/security/index.rss', 'https://www.csoonline.com/feed/', 'CSO Online'],
];

const RETIRED: [string, string][] = [
  ['https://www.cisa.gov/automated-indicator-sharing-ais.xml', 'never a news feed'],
  ['https://www.riskiq.com/feed/', 'bought by Microsoft, feed gone'],
  ['http://www.fireeye.com/blog/feed', 'brand retired, research moved to Google Mandiant'],
  ['https://www.digitalshadows.com/blog-and-research/feed/', 'bought by ReliaQuest, no feed'],
  ['https://blog.fox-it.com/feed/', 'feed gone (404), none found at NCC Group'],
  ['https://www.vice.com/en_us/rss/section/tech', 'Motherboard feed gone'],
  ['https://blogs.juniper.net/threat-research/feed', 'redirects to HPE, which refuses the request'],
  ['https://www.mcafee.com/blogs/feed', 'blocks automated requests'],
  ['https://www.intezer.com/blog/feed/', 'redirects the feed to robots.txt'],
  ['https://threatpost.com/feed/', 'stopped publishing in 2022'],
  ['http://www.veracode.com/blog/feed/', 'the feed is empty'],
];

// CISA Alerts only exists now as the feed "US-Cert (Current Activity)" already uses.
const MERGE_FROM = 'https://www.cisa.gov/news-events/alerts/rss';
const MERGE_INTO = 'https://us-cert.cisa.gov/ncas/current-activity.xml';

const apply = process.argv.includes('--apply');
const pool = new Pool({ connectionString: process.env.DATABASE_URL });
const client = await pool.connect();
try {
  await client.query('BEGIN');
  for (const [from, to, name] of MOVED) {
    const { rows } = await client.query('UPDATE rss_sources SET url = $2, name = coalesce($3, name) WHERE url = $1 RETURNING name', [from, to, name ?? null]);
    console.log(`move   ${rows.length} row(s)  ${rows[0]?.name ?? '(already done)'}  ${to}`);
  }
  for (const [url, reason] of RETIRED) {
    const { rows } = await client.query('UPDATE rss_sources SET is_active = false WHERE url = $1 AND is_active RETURNING name', [url]);
    console.log(`retire ${rows.length} row(s)  ${rows[0]?.name ?? url}: ${reason}`);
  }
  const followers = await client.query(`
    INSERT INTO user_source_preferences (user_id, source_id, is_active)
    SELECT DISTINCT p.user_id, target.id, true
    FROM user_source_preferences p
    JOIN rss_sources old ON old.id::text = p.source_id::text AND old.url = $1 AND old.is_active
    JOIN rss_sources target ON target.url = $2 AND target.is_active
    WHERE p.is_active AND NOT EXISTS (
      SELECT 1 FROM user_source_preferences q WHERE q.user_id = p.user_id AND q.source_id::text = target.id::text)`, [MERGE_FROM, MERGE_INTO]);
  const merged = await client.query(`UPDATE rss_sources SET is_active = false WHERE url = $1 AND is_active
    AND EXISTS (SELECT 1 FROM rss_sources t WHERE t.url = $2 AND t.is_active) RETURNING name`, [MERGE_FROM, MERGE_INTO]);
  console.log(`merge  ${merged.rows.length} row(s)  CISA Alerts (US) into US-Cert (Current Activity): ${followers.rowCount} follow(s) added`);
  await client.query(apply ? 'COMMIT' : 'ROLLBACK');
  console.log(apply ? 'Applied.' : 'Dry run: nothing was saved. Pass --apply to save.');
} catch (error) {
  await client.query('ROLLBACK');
  throw error;
} finally {
  client.release();
  await pool.end();
}
