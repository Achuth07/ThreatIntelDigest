import { sql, type SQL } from 'drizzle-orm';
import {
  DEFAULT_PLAN, FOLLOW_PLANS, FOLLOW_TOPICS, TECH_TYPES, checkFollow, fixedLabel, isTech,
  type Follow, type FollowPlan, type FollowRequest, type FollowType,
} from '../shared/follows.js';
import { CURATED_NAMES } from './api-v1/lib/sources.js';

// Follows (WHA-80, WHA-79): threat actors, the KEV catalog, news topics and industries, and catalog
// vendors and products. Stored in `subscriptions` (migrations/023_subscriptions.sql). Only signed-in
// users reach this module: the routes in api/index.ts need a session token, so crawlers never query it.

interface Executor { execute(query: SQL): Promise<{ rows: any[] }> }

export class FollowError extends Error {
  constructor(public status: 400 | 404 | 409, message: string) { super(message); }
}

/** How many items of each kind the follow feed returns. */
export const FEED_ARTICLE_LIMIT = 50;
export const FEED_KEV_LIMIT = 50;
export const FEED_CVE_LIMIT = 100;

const CURATED = sql`a.source IN (${sql.join(CURATED_NAMES.map(name => sql`${name}`), sql`, `)})`;

/** The user's plan. Everyone is on the default plan until paid plans exist. */
export function planFor(_userId: number): FollowPlan {
  return DEFAULT_PLAN;
}

function toFollow(row: any): Follow {
  const type = row.target_type as FollowType;
  const follow: Follow = {
    id: row.id,
    type,
    target: row.target_id,
    label: fixedLabel(type, row.target_id),
    createdAt: new Date(row.created_at).toISOString(),
  };
  if (type === 'actor') follow.label = row.actor_name ?? row.target_id;
  if (type === 'vendor' || type === 'product') {
    follow.vendor = row.vendor_slug ?? undefined;
    follow.label = row.vendor_name ?? row.target_id;
  }
  if (type === 'product') {
    follow.product = row.product_slug ?? undefined;
    follow.label = row.product_name ? `${row.vendor_name} ${row.product_name}` : row.target_id;
  }
  return follow;
}

// Joins that turn a subscription row into its labels. Catalog ids are compared as text, since
// target_id holds every kind of target.
const LABEL_JOINS = sql`
  LEFT JOIN threat_groups tg ON s.target_type = 'actor' AND tg.slug = s.target_id
  LEFT JOIN products pr ON s.target_type = 'product' AND pr.id::text = s.target_id
  LEFT JOIN vendors ve ON (s.target_type = 'vendor' AND ve.id::text = s.target_id) OR (s.target_type = 'product' AND ve.id = pr.vendor_id)`;
const LABEL_COLUMNS = sql`tg.name AS actor_name, ve.slug AS vendor_slug, ve.display_name AS vendor_name, pr.slug AS product_slug, pr.display_name AS product_name`;

/**
 * The follows of a project (WHA-83). Everyone who works in the project shares them (WHA-87);
 * callers resolve the project, and check access, first.
 */
export async function listFollows(db: Executor, projectId: string): Promise<Follow[]> {
  const { rows } = await db.execute(sql`
    SELECT s.id, s.target_type, s.target_id, s.created_at, ${LABEL_COLUMNS}
    FROM subscriptions s ${LABEL_JOINS}
    WHERE s.project_id = ${projectId}::uuid
    ORDER BY s.created_at, s.id`);
  return rows.map(toFollow);
}

/** Finds the catalog id for a vendor or product follow, from its id or its slugs. */
async function resolveCatalogTarget(db: Executor, checked: { type: 'vendor' | 'product'; target?: string; vendor?: string; product?: string }): Promise<string> {
  const query = checked.type === 'vendor'
    ? (checked.target
      ? sql`SELECT id FROM vendors WHERE id = ${Number(checked.target)}`
      : sql`SELECT id FROM vendors WHERE slug = ${checked.vendor}`)
    : (checked.target
      ? sql`SELECT id FROM products WHERE id = ${Number(checked.target)}`
      : sql`SELECT p.id FROM products p JOIN vendors v ON v.id = p.vendor_id WHERE v.slug = ${checked.vendor} AND p.slug = ${checked.product}`);
  const { rows } = await db.execute(query);
  if (!rows.length) throw new FollowError(404, checked.type === 'vendor' ? 'No such vendor in the catalog.' : 'No such product in the catalog.');
  return String(rows[0].id);
}

/**
 * Adds a follow to a project, recorded as added by the user. Following something already followed
 * returns the existing follow. Limits count every follow the user has added, across projects, so
 * splitting follows into projects does not raise them.
 */
export async function addFollow(db: Executor, userId: number, projectId: string, request: FollowRequest): Promise<{ follow: Follow; created: boolean }> {
  const checked = checkFollow(request.type, request.target, { vendor: request.vendor, product: request.product });
  if (!checked.ok) throw new FollowError(400, checked.message);

  let target = checked.target;
  if (checked.type === 'actor') {
    const { rows } = await db.execute(sql`SELECT 1 FROM threat_groups WHERE slug = ${checked.target} LIMIT 1`);
    if (!rows.length) throw new FollowError(404, 'No threat actor with that slug.');
  }
  if (checked.type === 'vendor' || checked.type === 'product') {
    target = await resolveCatalogTarget(db, checked as { type: 'vendor' | 'product'; target?: string; vendor?: string; product?: string });
  }
  const type = checked.type;

  const read = async () => (await db.execute(sql`
    SELECT s.id, s.target_type, s.target_id, s.created_at, ${LABEL_COLUMNS}
    FROM subscriptions s ${LABEL_JOINS}
    WHERE s.project_id = ${projectId}::uuid AND s.target_type = ${type} AND s.target_id = ${target}`)).rows[0];

  const existing = await read();
  if (existing) return { follow: toFollow(existing), created: false };

  const limits = FOLLOW_PLANS[planFor(userId)];
  const { rows: [counts] } = await db.execute(sql`
    SELECT count(*)::int AS total,
           count(*) FILTER (WHERE target_type IN (${sql.join(TECH_TYPES.map(t => sql`${t}`), sql`, `)}))::int AS technology
    FROM subscriptions WHERE user_id = ${userId}`);
  if (counts.total >= limits.total) throw new FollowError(409, `You can follow up to ${limits.total} things. Unfollow something first.`);
  if (isTech(type) && counts.technology >= limits.technology) {
    throw new FollowError(409, `You can follow up to ${limits.technology} vendors and products on your plan. Unfollow one first.`);
  }

  await db.execute(sql`
    INSERT INTO subscriptions (user_id, project_id, target_type, target_id) VALUES (${userId}, ${projectId}::uuid, ${type}, ${target})
    ON CONFLICT (project_id, target_type, target_id) DO NOTHING`);
  return { follow: toFollow(await read()), created: true };
}

/** Removes a follow from a project, whoever added it. False when the project has no such follow. */
export async function removeFollow(db: Executor, projectId: string, id: string): Promise<boolean> {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return false;
  const { rows } = await db.execute(sql`DELETE FROM subscriptions WHERE id = ${id} AND project_id = ${projectId}::uuid RETURNING id`);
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

/** A CVE affecting followed technology, in the shape the watchlist's CVE list uses. */
export interface FeedCve {
  id: string; publishedDate: string; cvssV3Severity: string | null; cvssV3Score: string | null; epssScore: number | null;
  isKev: boolean;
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
  keyword: { articles: any[]; kevs: any[]; cves?: any[] },
  followed: { articles: FeedArticle[]; kevs: FeedKev[]; cves?: FeedCve[] },
): { articles: any[]; kevs: any[]; cves: any[] } {
  const stamp = (value: unknown) => (value ? new Date(value as string).toISOString() : '');
  const keywordArticles = keyword.articles.map(a => ({ ...a, matchedBy: ['Keyword'] }));
  const keywordKevs = keyword.kevs.map(k => ({ ...k, matchedBy: ['Keyword'] }));
  return {
    articles: mergeByKey([...keywordArticles, ...followed.articles], a => a.id)
      .sort((a, b) => stamp(b.publishedAt).localeCompare(stamp(a.publishedAt))),
    kevs: mergeByKey([...keywordKevs, ...followed.kevs], k => k.cveID)
      .sort((a, b) => stamp(b.dateAdded).localeCompare(stamp(a.dateAdded))),
    cves: mergeByKey([...(keyword.cves ?? []).map(c => ({ ...c, matchedBy: ['Keyword'] })), ...(followed.cves ?? [])], c => c.id)
      .sort((a, b) => stamp(b.publishedDate).localeCompare(stamp(a.publishedDate))),
  };
}

/** Recent articles and KEV entries for everything the user follows, newest first. */
export async function followFeed(db: Executor, follows: Follow[]): Promise<{ articles: FeedArticle[]; kevs: FeedKev[]; cves: FeedCve[] }> {
  const byType = (type: FollowType) => follows.filter(f => f.type === type);
  const articleQueries: Promise<FeedArticle[]>[] = [];
  const kevQueries: Promise<FeedKev[]>[] = [];
  const cveQueries: Promise<FeedCve[]>[] = [];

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

  // Followed technology (WHA-79): CVEs exactly matched through the catalog, and their KEV entries.
  const tech = techMatcher(byType('product'), byType('vendor'));
  if (tech.any) {
    cveQueries.push(db.execute(sql`
      SELECT v.id, v.published_date, v.cvss_v3_severity, v.cvss_v3_score, v.epss_score, v.vendors,
             (k.cve_id IS NOT NULL) AS is_kev, cp.product_ids
      FROM vulnerabilities v
      LEFT JOIN cve_products cp ON cp.cve_id = v.id
      LEFT JOIN known_exploited_vulnerabilities k ON k.cve_id = v.id
      WHERE v.id IN (${tech.cveIds})
      ORDER BY v.published_date DESC, v.id DESC LIMIT ${FEED_CVE_LIMIT}`)
      .then(({ rows }) => rows.map(row => ({
        id: row.id, publishedDate: iso(row.published_date)!, cvssV3Severity: row.cvss_v3_severity ?? null,
        cvssV3Score: row.cvss_v3_score ?? null, epssScore: row.epss_score == null ? null : Number(row.epss_score),
        isKev: !!row.is_kev, matchedBy: tech.reasons(row.product_ids, row.vendors),
      }))));
    kevQueries.push(db.execute(sql`
      SELECT k.cve_id, k.vendor_project, k.product, k.vulnerability_name, k.date_added, k.short_description, k.due_date,
             k.known_ransomware_campaign_use, cp.product_ids, v.vendors
      FROM known_exploited_vulnerabilities k
      LEFT JOIN cve_products cp ON cp.cve_id = k.cve_id
      LEFT JOIN vulnerabilities v ON v.id = k.cve_id
      WHERE k.cve_id IN (${tech.cveIds})
      ORDER BY k.date_added DESC, k.cve_id LIMIT ${FEED_KEV_LIMIT}`)
      .then(({ rows }) => rows.map(row => ({ ...toKev(row, ''), matchedBy: tech.reasons(row.product_ids, row.vendors) }))));
  }

  const [articleLists, kevLists, cveLists] = await Promise.all([Promise.all(articleQueries), Promise.all(kevQueries), Promise.all(cveQueries)]);
  const articles = mergeByKey(articleLists.flat(), a => a.id)
    .sort((a, b) => b.publishedAt.localeCompare(a.publishedAt))
    .slice(0, FEED_ARTICLE_LIMIT);
  const kevs = mergeByKey(kevLists.flat(), k => k.cveID).sort((a, b) => b.dateAdded.localeCompare(a.dateAdded));
  const cves = cveLists.flat();
  return { articles, kevs, cves };
}

/**
 * Matching for vendor and product follows. Products match through cve_products (CPE configurations);
 * vendors through vulnerabilities.vendors, the vendor slugs of every CPE in the record. Both columns
 * have GIN indexes.
 */
export function techMatcher(products: Follow[], vendors: Follow[]) {
  const productIds = products.map(f => Number(f.target)).filter(Number.isInteger);
  const vendorSlugs = vendors.map(f => f.vendor).filter((v): v is string => !!v);
  const productLabels = new Map(products.map(f => [Number(f.target), f.label]));
  const vendorLabels = new Map(vendors.filter(f => f.vendor).map(f => [f.vendor!, f.label]));

  const parts: SQL[] = [];
  if (productIds.length) {
    parts.push(sql`SELECT cve_id FROM cve_products WHERE product_ids && ARRAY[${sql.join(productIds.map(id => sql`${id}`), sql`, `)}]::int[]`);
  }
  if (vendorSlugs.length) {
    parts.push(sql`SELECT id FROM vulnerabilities WHERE vendors ?| ARRAY[${sql.join(vendorSlugs.map(slug => sql`${slug}`), sql`, `)}]::text[]`);
  }

  return {
    any: parts.length > 0,
    cveIds: sql.join(parts, sql` UNION `),
    reasons(productIdsOfCve: unknown, vendorsOfCve: unknown): string[] {
      const out: string[] = [];
      for (const id of Array.isArray(productIdsOfCve) ? productIdsOfCve : []) {
        const label = productLabels.get(Number(id));
        if (label && !out.includes(label)) out.push(label);
      }
      for (const slug of Array.isArray(vendorsOfCve) ? vendorsOfCve : []) {
        const label = vendorLabels.get(slug);
        if (label && !out.includes(label)) out.push(label);
      }
      return out;
    },
  };
}

// ---- The vendor and product picker, and turning keywords into vendor follows (WHA-79) ----

export interface CatalogMatch {
  type: 'vendor' | 'product';
  id: number;
  label: string;
  vendor: string;
  product?: string;
  cves: number;
}

const likePrefix = (value: string) => `${value.replace(/[\\%_]/g, '\\$&')}%`;

/** Vendors and products whose name or slug starts with the query, most CVEs first. */
export async function searchCatalog(db: Executor, query: string): Promise<CatalogMatch[]> {
  const q = query.trim().toLowerCase().replace(/\s+/g, ' ');
  if (q.length < 2 || q.length > 80) return [];
  const prefix = likePrefix(q);
  // "microsoft windows" also searches products named windows% from vendors named microsoft%.
  const [first, ...rest] = q.split(' ');
  const vendorAndProduct = rest.length
    ? sql`OR (v.slug LIKE ${likePrefix(first)} AND (lower(p.display_name) LIKE ${likePrefix(rest.join(' '))} OR p.slug LIKE ${likePrefix(rest.join('_'))}))`
    : sql``;

  const [vendors, products] = await Promise.all([
    db.execute(sql`
      SELECT v.id, v.slug, v.display_name, coalesce(c.cve_count, 0)::int AS cves
      FROM vendors v LEFT JOIN vendor_cve_counts c ON c.vendor_id = v.id
      WHERE lower(v.display_name) LIKE ${prefix} OR v.slug LIKE ${prefix}
      ORDER BY cves DESC, v.slug LIMIT 8`),
    db.execute(sql`
      SELECT p.id, p.slug, p.display_name, v.slug AS vendor_slug, v.display_name AS vendor_name, coalesce(c.cve_count, 0)::int AS cves
      FROM products p JOIN vendors v ON v.id = p.vendor_id LEFT JOIN product_cve_counts c ON c.product_id = p.id
      WHERE lower(p.display_name) LIKE ${prefix} OR p.slug LIKE ${prefix} ${vendorAndProduct}
      ORDER BY cves DESC, p.slug LIMIT 12`),
  ]);
  return [
    ...vendors.rows.map(row => ({ type: 'vendor' as const, id: row.id, label: row.display_name, vendor: row.slug, cves: row.cves })),
    ...products.rows.map(row => ({
      type: 'product' as const, id: row.id, label: `${row.vendor_name} ${row.display_name}`, vendor: row.vendor_slug, product: row.slug, cves: row.cves,
    })),
  ];
}

export interface KeywordMatch { keywordId: string; keyword: string; vendorId: number; vendor: string; label: string }

/**
 * Watchlist keywords that name a catalog vendor exactly, and that the user does not follow yet.
 * A keyword matching on free text also hits unrelated mentions; a vendor follow matches CVEs exactly.
 */
export async function keywordVendorMatches(db: Executor, userId: number, projectId: string): Promise<KeywordMatch[]> {
  const { rows } = await db.execute(sql`
    SELECT DISTINCT ON (w.id) w.id, w.keyword, v.id AS vendor_id, v.slug, v.display_name
    FROM watchlist_items w
    JOIN vendors v ON v.slug = lower(trim(w.keyword)) OR lower(v.display_name) = lower(trim(w.keyword))
    WHERE w.user_id = ${userId}
      AND NOT EXISTS (SELECT 1 FROM subscriptions s WHERE s.project_id = ${projectId}::uuid AND s.target_type = 'vendor' AND s.target_id = v.id::text)
    ORDER BY w.id, (v.slug = lower(trim(w.keyword))) DESC, v.id`);
  return rows.map(row => ({ keywordId: row.id, keyword: row.keyword, vendorId: row.vendor_id, vendor: row.slug, label: row.display_name }));
}

/** Replaces a watchlist keyword that names a vendor with a follow of that vendor in the given project. */
export async function convertKeyword(db: Executor, userId: number, projectId: string, keywordId: unknown): Promise<Follow> {
  if (typeof keywordId !== 'string') throw new FollowError(400, 'keywordId is required.');
  const match = (await keywordVendorMatches(db, userId, projectId)).find(m => m.keywordId === keywordId);
  if (!match) throw new FollowError(404, 'That keyword does not name a vendor you can follow.');
  const { follow } = await addFollow(db, userId, projectId, { type: 'vendor', target: String(match.vendorId) });
  await db.execute(sql`DELETE FROM watchlist_items WHERE id = ${keywordId} AND user_id = ${userId}`);
  return follow;
}
