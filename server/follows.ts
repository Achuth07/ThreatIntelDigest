import { sql, type SQL } from 'drizzle-orm';
import {
  FOLLOW_TOPICS, MAX_FOLLOWS, checkFollow, fixedLabel, type Follow, type FollowType,
} from '../shared/follows.js';
import { CURATED_NAMES } from './api-v1/lib/sources.js';

// Follows (WHA-80): threat actors, the KEV catalog, news topics and industries. Stored in
// `subscriptions` (migrations/023_subscriptions.sql). Only signed-in users reach this module:
// the routes in api/index.ts need a session token, so crawlers never query it.

interface Executor { execute(query: SQL): Promise<{ rows: any[] }> }

export class FollowError extends Error {
  constructor(public status: 400 | 404 | 409, message: string) { super(message); }
}

/** How many items of each kind the follow feed returns. */
export const FEED_ARTICLE_LIMIT = 50;
export const FEED_KEV_LIMIT = 50;

const CURATED = sql`a.source IN (${sql.join(CURATED_NAMES.map(name => sql`${name}`), sql`, `)})`;

function toFollow(row: any): Follow {
  const type = row.target_type as FollowType;
  return {
    id: row.id,
    type,
    target: row.target_id,
    label: type === 'actor' ? (row.actor_name ?? row.target_id) : fixedLabel(type, row.target_id),
    createdAt: new Date(row.created_at).toISOString(),
  };
}

export async function listFollows(db: Executor, userId: number): Promise<Follow[]> {
  const { rows } = await db.execute(sql`
    SELECT s.id, s.target_type, s.target_id, s.created_at, tg.name AS actor_name
    FROM subscriptions s
    LEFT JOIN threat_groups tg ON s.target_type = 'actor' AND tg.slug = s.target_id
    WHERE s.user_id = ${userId} AND s.target_type IN ('actor', 'kev', 'topic', 'industry')
    ORDER BY s.created_at, s.id`);
  return rows.map(toFollow);
}

/** Adds a follow. Following something already followed returns the existing follow. */
export async function addFollow(db: Executor, userId: number, type: unknown, target: unknown): Promise<{ follow: Follow; created: boolean }> {
  const checked = checkFollow(type, target);
  if (!checked.ok) throw new FollowError(400, checked.message);

  let actorName: string | null = null;
  if (checked.type === 'actor') {
    const { rows } = await db.execute(sql`SELECT name FROM threat_groups WHERE slug = ${checked.target} LIMIT 1`);
    if (!rows.length) throw new FollowError(404, 'No threat actor with that slug.');
    actorName = rows[0].name;
  }

  const existing = await db.execute(sql`
    SELECT id, target_type, target_id, created_at FROM subscriptions
    WHERE user_id = ${userId} AND target_type = ${checked.type} AND target_id = ${checked.target}`);
  if (existing.rows.length) return { follow: toFollow({ ...existing.rows[0], actor_name: actorName }), created: false };

  const { rows: [{ count }] } = await db.execute(sql`SELECT count(*)::int AS count FROM subscriptions WHERE user_id = ${userId}`);
  if (count >= MAX_FOLLOWS) throw new FollowError(409, `You can follow up to ${MAX_FOLLOWS} things. Unfollow something first.`);

  const { rows } = await db.execute(sql`
    INSERT INTO subscriptions (user_id, target_type, target_id) VALUES (${userId}, ${checked.type}, ${checked.target})
    ON CONFLICT (user_id, target_type, target_id) DO UPDATE SET target_id = EXCLUDED.target_id
    RETURNING id, target_type, target_id, created_at`);
  return { follow: toFollow({ ...rows[0], actor_name: actorName }), created: true };
}

/** Removes one of the user's follows. False when there is no such follow for this user. */
export async function removeFollow(db: Executor, userId: number, id: string): Promise<boolean> {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return false;
  const { rows } = await db.execute(sql`DELETE FROM subscriptions WHERE id = ${id} AND user_id = ${userId} RETURNING id`);
  return rows.length > 0;
}

// ---- The follow feed ----

export interface FeedArticle {
  id: string; title: string; summary: string | null; url: string; source: string; sourceIcon: string | null;
  publishedAt: string; threatLevel: string | null; tags: string[]; targetedIndustries: string[]; readTime: number | null;
  /** Why it is in the feed, e.g. "APT29" or "Topic: Ransomware". */
  matchedBy: string[];
}

export interface FeedKev {
  cveID: string; vendorProject: string; product: string; vulnerabilityName: string; dateAdded: string;
  shortDescription: string; dueDate: string | null; knownRansomwareCampaignUse: string | null;
  matchedBy: string[];
}

const iso = (value: unknown) => (value ? new Date(value as string).toISOString() : null);

function toArticle(row: any, reason: string): FeedArticle {
  return {
    id: row.id, title: row.title, summary: row.summary, url: row.url, source: row.source, sourceIcon: row.source_icon ?? null,
    publishedAt: iso(row.published_at)!, threatLevel: row.threat_level ?? null, tags: row.tags ?? [],
    targetedIndustries: Array.isArray(row.targeted_industries) ? row.targeted_industries : [], readTime: row.read_time ?? null,
    matchedBy: [reason],
  };
}

function toKev(row: any, reason: string): FeedKev {
  return {
    cveID: row.cve_id, vendorProject: row.vendor_project, product: row.product, vulnerabilityName: row.vulnerability_name,
    dateAdded: iso(row.date_added)!, shortDescription: row.short_description, dueDate: iso(row.due_date),
    knownRansomwareCampaignUse: row.known_ransomware_campaign_use ?? null, matchedBy: [reason],
  };
}

/** Postgres regular expression that matches any of the terms as whole words, ignoring case with ~*. */
export function termsPattern(terms: string[]): string {
  const escaped = terms.map(term => term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  return `\\m(${escaped.join('|')})\\M`;
}

const ARTICLE_COLUMNS = sql`a.id, a.title, a.summary, a.url, a.source, a.source_icon, a.published_at, a.threat_level, a.tags, a.targeted_industries, a.read_time`;

/** Merges items that appear for several follows into one, keeping every reason. */
export function mergeByKey<T extends { matchedBy: string[] }>(items: T[], key: (item: T) => string): T[] {
  const merged = new Map<string, T>();
  for (const item of items) {
    const seen = merged.get(key(item));
    if (!seen) merged.set(key(item), { ...item, matchedBy: [...item.matchedBy] });
    else for (const reason of item.matchedBy) if (!seen.matchedBy.includes(reason)) seen.matchedBy.push(reason);
  }
  return [...merged.values()];
}

/**
 * Adds the follow feed to the watchlist's keyword matches (GET /api/watchlist/feed), so one page
 * shows both. Keyword matches are marked "Keyword"; an item found both ways keeps both reasons.
 */
export function combineFeeds(
  keyword: { articles: any[]; kevs: any[] },
  followed: { articles: FeedArticle[]; kevs: FeedKev[] },
): { articles: any[]; kevs: any[] } {
  const stamp = (value: unknown) => (value ? new Date(value as string).toISOString() : '');
  const keywordArticles = keyword.articles.map(a => ({ ...a, matchedBy: ['Keyword'] }));
  const keywordKevs = keyword.kevs.map(k => ({ ...k, matchedBy: ['Keyword'] }));
  return {
    articles: mergeByKey([...keywordArticles, ...followed.articles], a => a.id)
      .sort((a, b) => stamp(b.publishedAt).localeCompare(stamp(a.publishedAt))),
    kevs: mergeByKey([...keywordKevs, ...followed.kevs], k => k.cveID)
      .sort((a, b) => stamp(b.dateAdded).localeCompare(stamp(a.dateAdded))),
  };
}

/** Recent articles and KEV entries for everything the user follows, newest first. */
export async function followFeed(db: Executor, follows: Follow[]): Promise<{ articles: FeedArticle[]; kevs: FeedKev[] }> {
  const byType = (type: FollowType) => follows.filter(f => f.type === type);
  const articleQueries: Promise<FeedArticle[]>[] = [];
  const kevQueries: Promise<FeedKev[]>[] = [];

  const actors = byType('actor');
  if (actors.length) {
    articleQueries.push(db.execute(sql`
      SELECT ${ARTICLE_COLUMNS}, array_agg(DISTINCT tg.name) AS actor_names
      FROM articles a
      JOIN article_threat_groups atg ON atg.article_id = a.id
      JOIN threat_groups tg ON tg.id = atg.threat_group_id
      WHERE tg.slug IN (${sql.join(actors.map(f => sql`${f.target}`), sql`, `)}) AND ${CURATED}
      GROUP BY a.id
      ORDER BY a.published_at DESC LIMIT ${FEED_ARTICLE_LIMIT}`)
      .then(({ rows }) => rows.map(row => ({ ...toArticle(row, ''), matchedBy: [...row.actor_names].sort() }))));
  }

  for (const topic of byType('topic')) {
    const pattern = termsPattern(FOLLOW_TOPICS[topic.target] ?? [topic.target]);
    articleQueries.push(db.execute(sql`
      SELECT ${ARTICLE_COLUMNS} FROM articles a
      WHERE ${CURATED} AND (a.title ~* ${pattern} OR coalesce(a.summary, '') ~* ${pattern} OR coalesce(array_to_string(a.tags, ' '), '') ~* ${pattern})
      ORDER BY a.published_at DESC LIMIT ${FEED_ARTICLE_LIMIT}`)
      .then(({ rows }) => rows.map(row => toArticle(row, `Topic: ${topic.target}`))));
  }

  for (const industry of byType('industry')) {
    articleQueries.push(db.execute(sql`
      SELECT ${ARTICLE_COLUMNS} FROM articles a
      WHERE ${CURATED} AND a.targeted_industries @> ${JSON.stringify([industry.target])}::jsonb
      ORDER BY a.published_at DESC LIMIT ${FEED_ARTICLE_LIMIT}`)
      .then(({ rows }) => rows.map(row => toArticle(row, `Industry: ${industry.target}`))));
  }

  const kev = byType('kev');
  const ransomwareOnly = kev.length > 0 && kev.every(f => f.target === 'ransomware');
  if (kev.length) {
    kevQueries.push(db.execute(sql`
      SELECT cve_id, vendor_project, product, vulnerability_name, date_added, short_description, due_date, known_ransomware_campaign_use
      FROM known_exploited_vulnerabilities
      ${ransomwareOnly ? sql`WHERE known_ransomware_campaign_use = 'Known'` : sql``}
      ORDER BY date_added DESC, cve_id LIMIT ${FEED_KEV_LIMIT}`)
      .then(({ rows }) => rows.map(row => toKev(row, row.known_ransomware_campaign_use === 'Known' && kev.some(f => f.target === 'ransomware')
        ? 'Ransomware-linked KEV' : 'KEV catalog'))));
  }

  const [articleLists, kevLists] = await Promise.all([Promise.all(articleQueries), Promise.all(kevQueries)]);
  const articles = mergeByKey(articleLists.flat(), a => a.id)
    .sort((a, b) => b.publishedAt.localeCompare(a.publishedAt))
    .slice(0, FEED_ARTICLE_LIMIT);
  const kevs = mergeByKey(kevLists.flat(), k => k.cveID).sort((a, b) => b.dateAdded.localeCompare(a.dateAdded));
  return { articles, kevs };
}
