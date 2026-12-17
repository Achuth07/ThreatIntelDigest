import { beforeAll, describe, expect, it } from 'vitest';
import { sql } from 'drizzle-orm';
import { useTestDb } from '../helpers/db.js';
import { getDb } from '../../server/db.js';
import { ARTICLE_EXCERPT_MAX, shortSummary } from '../../server/api-v1/lib/text.js';
import { linkArticleActors, loadActors, rebuildNewsActorCves, relinkArticleActors } from '../../server/services/actor-news.js';

useTestDb();
let db: any;
beforeAll(() => { db = getDb(); });

// An article whose actor is named far past the excerpt.
async function storeLongArticle(url: string) {
  const { rows: [group] } = await db.execute(sql`
    INSERT INTO threat_groups (stix_id, name, slug, aliases, attack_status) VALUES (${url}, ${`Velvet Heron ${url.slice(-1).toUpperCase()}1`}, ${url}, '[]', 'active') RETURNING id, name`);
  const fullText = `${'Attackers moved through the network. '.repeat(60)} We attribute this to ${group.name}.`;
  const excerpt = shortSummary(fullText, ARTICLE_EXCERPT_MAX)!;
  const { rows: [article] } = await db.execute(sql`
    INSERT INTO articles (title, summary, url, source, published_at) VALUES ('Intrusion report', ${excerpt}, ${url}, 'Test', now()) RETURNING id`);
  const actors = await loadActors(db);
  await linkArticleActors(db, actors, article.id, `Intrusion report ${fullText}`);
  return { group, article, excerpt };
}
const linksOf = async (articleId: string) =>
  (await db.execute(sql`SELECT threat_group_id FROM article_threat_groups WHERE article_id = ${articleId}::uuid`)).rows.map((r: any) => r.threat_group_id);

describe('article excerpts', () => {
  it('cut at a word, within the limit, and leave short text alone', () => {
    const cut = shortSummary('word '.repeat(400), ARTICLE_EXCERPT_MAX)!;
    expect(cut.length).toBeLessThanOrEqual(ARTICLE_EXCERPT_MAX);
    expect(cut).toMatch(/word…$/);
    expect(shortSummary('A short summary.', ARTICLE_EXCERPT_MAX)).toBe('A short summary.');
  });

  it('keep actor links found only in the full text, through the weekly job, without duplicates', async () => {
    const { group, article, excerpt } = await storeLongArticle('https://example.com/a');
    expect(excerpt).not.toContain(group.name);
    await relinkArticleActors(db);
    await relinkArticleActors(db);
    expect(await linksOf(article.id)).toEqual([group.id]);
  });

  it('use those links for actor-CVE pairs', async () => {
    const { group, article } = await storeLongArticle('https://example.com/b');
    await db.execute(sql`INSERT INTO article_cves (cve_id, article_url, article_id, title, source, published_at, found_in)
      VALUES ('CVE-2026-11111', 'https://example.com/b', ${article.id}::uuid, 'Intrusion report', 'Test', now(), 'content')`);
    await rebuildNewsActorCves(db);
    const { rows } = await db.execute(sql`SELECT cve_id FROM actor_cves WHERE threat_group_id = ${group.id}::uuid AND source = 'news'`);
    expect(rows).toEqual([{ cve_id: 'CVE-2026-11111' }]);
  });

  it('drop links to actors ATT&CK has revoked', async () => {
    const { group, article } = await storeLongArticle('https://example.com/c');
    await db.execute(sql`UPDATE threat_groups SET attack_status = 'revoked' WHERE id = ${group.id}::uuid`);
    await relinkArticleActors(db);
    expect(await linksOf(article.id)).toEqual([]);
  });
});
