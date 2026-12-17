import { sql, type SQL } from 'drizzle-orm';
import { compileActors, findActors } from './actor-matching.js';

// Links threat actors to news articles and, through them, to CVEs (WHA-55).

interface Executor { execute(query: SQL): Promise<{ rows: any[] }> }
interface Database extends Executor { transaction<T>(run: (tx: Executor) => Promise<T>): Promise<T> }

// Roundups and bulletins name many CVEs and sometimes an actor in passing; pairing all of them
// would bury the useful links. Articles naming more CVEs than this are left out of actor-CVE links.
export const MAX_CVES_FOR_COOCCURRENCE = 10;

export async function loadActors(db: Executor) {
  const { rows } = await db.execute(sql`SELECT id, name, aliases FROM threat_groups WHERE attack_status <> 'revoked'`);
  return compileActors(rows.map(row => ({ id: row.id, name: row.name, aliases: row.aliases ?? [] })));
}

// Links one new article to the actors its full text names. Called as it is stored, because only a
// short excerpt of the text is kept.
export async function linkArticleActors(db: Executor, actors: ReturnType<typeof compileActors>, articleId: string, text: string): Promise<number> {
  const groupIds = [...new Set(findActors(actors, text))];
  if (groupIds.length === 0) return 0;
  await db.execute(sql`INSERT INTO article_threat_groups (article_id, threat_group_id) VALUES ${sql.join(groupIds.map(id => sql`(${articleId}::uuid, ${id}::uuid)`), sql`, `)}`);
  return groupIds.length;
}

// Adds links for the newest articles, so actors and aliases added since an article was stored are
// picked up. Existing links stay: many came from the full text, which is no longer here to check.
// Links to actors ATT&CK has revoked are removed.
export async function relinkArticleActors(db: Database, limit = 2000) {
  const actors = await loadActors(db);
  const { rows: articles } = await db.execute(sql`SELECT id, title, summary FROM articles ORDER BY published_at DESC LIMIT ${limit}`);
  const wanted: { articleId: string; groupId: string }[] = [];
  for (const article of articles) {
    for (const groupId of findActors(actors, `${article.title} ${article.summary ?? ''}`)) wanted.push({ articleId: article.id, groupId });
  }

  return db.transaction(async tx => {
    const { rows: before } = await tx.execute(sql`SELECT count(*)::int AS n FROM article_threat_groups`);
    await tx.execute(sql`DELETE FROM article_threat_groups g USING threat_groups t WHERE t.id = g.threat_group_id AND t.attack_status = 'revoked'`);
    const { rows: existing } = await tx.execute(sql`SELECT article_id, threat_group_id FROM article_threat_groups`);
    const known = new Set(existing.map(row => `${row.article_id}|${row.threat_group_id}`));
    const missing = wanted.filter(link => !known.has(`${link.articleId}|${link.groupId}`));
    for (let i = 0; i < missing.length; i += 500) {
      const chunk = missing.slice(i, i + 500);
      await tx.execute(sql`INSERT INTO article_threat_groups (article_id, threat_group_id) VALUES ${sql.join(chunk.map(link => sql`(${link.articleId}::uuid, ${link.groupId}::uuid)`), sql`, `)}`);
    }
    const { rows: after } = await tx.execute(sql`SELECT count(*)::int AS n FROM article_threat_groups`);
    return { articlesScanned: articles.length, linksBefore: before[0].n, linksAfter: after[0].n };
  });
}

// Rebuilds the 'news' rows of actor_cves from every article that ever named a CVE. article_cves
// keeps each article's title after the article is cleaned up, so links from old news survive;
// the summary and the article's own actor links are used while the article still exists.
export async function rebuildNewsActorCves(db: Database) {
  const actors = await loadActors(db);
  const { rows } = await db.execute(sql`
    SELECT l.article_url, max(l.title) AS title, max(l.published_at) AS published_at, max(a.summary) AS summary,
           array_agg(DISTINCT l.cve_id) AS cve_ids,
           (SELECT array_agg(DISTINCT g.threat_group_id::text) FROM article_threat_groups g WHERE g.article_id = (max(l.article_id::text))::uuid) AS group_ids
    FROM article_cves l LEFT JOIN articles a ON a.id = l.article_id
    GROUP BY l.article_url
  `);

  // groupId|cveId -> newest article and how many articles back the pair
  const pairs = new Map<string, { groupId: string; cveId: string; title: string; url: string; publishedAt: Date; count: number }>();
  let articlesUsed = 0, skippedRoundups = 0;
  for (const row of rows) {
    const cveIds: string[] = row.cve_ids ?? [];
    const groupIds = [...new Set<string>([...findActors(actors, `${row.title} ${row.summary ?? ''}`), ...(row.group_ids ?? [])])];
    if (groupIds.length === 0) continue;
    if (cveIds.length > MAX_CVES_FOR_COOCCURRENCE) { skippedRoundups++; continue; }
    articlesUsed++;
    const publishedAt = new Date(row.published_at);
    for (const groupId of groupIds) {
      for (const cveId of cveIds) {
        const key = `${groupId}|${cveId}`;
        const existing = pairs.get(key);
        if (!existing) pairs.set(key, { groupId, cveId, title: row.title, url: row.article_url, publishedAt, count: 1 });
        else {
          existing.count++;
          if (publishedAt > existing.publishedAt) Object.assign(existing, { title: row.title, url: row.article_url, publishedAt });
        }
      }
    }
  }

  const links = [...pairs.values()];
  await db.transaction(async tx => {
    await tx.execute(sql`DELETE FROM actor_cves WHERE source = 'news'`);
    for (let i = 0; i < links.length; i += 500) {
      const chunk = links.slice(i, i + 500);
      await tx.execute(sql`
        INSERT INTO actor_cves (threat_group_id, cve_id, source, confidence, evidence, evidence_url, evidence_count)
        VALUES ${sql.join(chunk.map(link => sql`(${link.groupId}::uuid, ${link.cveId}, 'news', 'low', ${link.title}, ${link.url}, ${link.count})`), sql`, `)}
      `);
    }
  });
  return { articlesWithCves: rows.length, articlesUsed, skippedRoundups, links: links.length };
}
