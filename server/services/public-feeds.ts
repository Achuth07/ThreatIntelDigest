/**
 * Public data feeds (WHA-31): new CISA KEV entries and the latest critical CVEs, as RSS 2.0 and
 * JSON Feed 1.1. Anyone may read them without an account; reuse needs a visible link back to
 * WhatCyber (see FEED_ATTRIBUTION and the /feeds page).
 *
 * The data functions take a neon `Sql` client, like server/services/hub-data.ts. The renderers are
 * pure so they can be tested without a database.
 *
 * Feed readers poll all day, and the CDN keeps a feed for 15 minutes, so a request reaches the function
 * every few minutes. Those requests are answered from R2 and never touch Postgres: otherwise they alone
 * keep the Neon compute awake. The jobs that change the data (KEV, NVD and EPSS syncs) call publishFeeds.
 */

import { hashIp, hit, pruneOldWindows, type Limit } from '../api-v1/rate-limit.js';
import type { SQL } from 'drizzle-orm';
import { load } from './cve-page-data.js';
import type { Sql } from './hub-data.js';
import { writePageData } from './r2.js';
import { SEARCH_VECTOR_HEAD, excerptFromSearchVector } from './cve-text.js';
import { FEEDS_ORIGIN, FEED_ATTRIBUTION, FEED_CACHE_MINUTES, FEED_LIMIT_PER_HOUR, FEED_LIMIT_PER_MINUTE, FEED_SIZE } from '../../client/src/lib/public-feeds-docs.js';

export const SITE_ORIGIN = FEEDS_ORIGIN;
export { FEED_ATTRIBUTION, FEED_SIZE };
/** How long the CDN may serve a feed without asking the function again. */
export const FEED_CACHE_SECONDS = FEED_CACHE_MINUTES * 60;

export interface FeedItem {
  /** Stable identifier; the item's page on WhatCyber. */
  url: string;
  title: string;
  summary: string;
  published: Date;
  tags: string[];
  /** Machine-readable fields, shown only in the JSON feed. */
  data: Record<string, unknown>;
}

export interface Feed {
  slug: 'kev' | 'critical-cves';
  title: string;
  description: string;
  homeUrl: string;
  items: FeedItem[];
}

export const FEED_SLUGS = ['kev', 'critical-cves'] as const;
export const FEED_FORMATS = ['xml', 'json'] as const;
export type FeedFormat = (typeof FEED_FORMATS)[number];

export function feedPath(slug: string, format: FeedFormat): string {
  return `/feeds/${slug}.${format}`;
}

/** "/feeds/kev.xml" -> { slug: 'kev', format: 'xml' }, or null for anything else. */
export function parseFeedPath(pathname: string): { slug: Feed['slug']; format: FeedFormat } | null {
  const m = pathname.match(/^\/feeds\/([a-z-]+)\.(xml|json)$/);
  if (!m || !(FEED_SLUGS as readonly string[]).includes(m[1])) return null;
  return { slug: m[1] as Feed['slug'], format: m[2] as FeedFormat };
}

// ---- Data ----

const num = (value: unknown): number | null => (value === null || value === undefined || value === '' || !Number.isFinite(Number(value)) ? null : Number(value));
const day = (value: unknown): string | null => (value ? String(value).slice(0, 10) : null);

// CISA often repeats the vendor in the product ("Vite", "Vite"; "Microsoft", "Microsoft Exchange").
const vendorProduct = (vendor: string, product: string) =>
  product.toLowerCase().startsWith(vendor.toLowerCase()) ? product : `${vendor} ${product}`;

/** The newest entries in the CISA KEV catalog, by the date CISA added them. */
export async function getKevFeed(query: Sql, limit = FEED_SIZE): Promise<Feed> {
  const rows = await query`
    SELECT k.cve_id, k.vendor_project, k.product, k.vulnerability_name, k.short_description,
           to_char(k.date_added, 'YYYY-MM-DD') AS date_added,
           to_char(k.due_date, 'YYYY-MM-DD') AS due_date,
           k.known_ransomware_campaign_use AS ransomware,
           v.cvss_v3_score::numeric AS cvss, v.epss_score::numeric AS epss
    FROM known_exploited_vulnerabilities k
    LEFT JOIN vulnerabilities v ON v.id = k.cve_id
    ORDER BY k.date_added DESC, k.cve_id DESC
    LIMIT ${limit}`;

  return {
    slug: 'kev',
    title: 'WhatCyber: new CISA KEV entries',
    description: 'Vulnerabilities CISA has just added to its Known Exploited Vulnerabilities catalog, with the federal due date and whether ransomware use is known.',
    homeUrl: `${SITE_ORIGIN}/cisa-kev`,
    items: rows.map((r: any): FeedItem => {
      const ransomware = r.ransomware === 'Known';
      const due = day(r.due_date);
      const cvss = num(r.cvss);
      const epss = num(r.epss);
      const summary = [
        `${vendorProduct(r.vendor_project, r.product)}: ${r.vulnerability_name}.`,
        r.short_description,
        due ? `CISA due date: ${due}.` : null,
        ransomware ? 'Known to be used in ransomware campaigns.' : null,
      ].filter(Boolean).join(' ');
      return {
        url: `${SITE_ORIGIN}/cve/${r.cve_id}`,
        title: `${r.cve_id}: ${vendorProduct(r.vendor_project, r.product)}`,
        summary,
        published: new Date(`${day(r.date_added)}T00:00:00Z`),
        tags: [r.vendor_project, ...(ransomware ? ['ransomware'] : [])],
        data: {
          cve: r.cve_id,
          vendor: r.vendor_project,
          product: r.product,
          name: r.vulnerability_name,
          date_added: day(r.date_added),
          due_date: due,
          known_ransomware_use: ransomware,
          cvss_v3: cvss,
          epss,
        },
      };
    }),
  };
}

/** The most recently published CVEs with a CVSS v3 base score of 9.0 or more. */
export async function getCriticalCveFeed(query: Sql, limit = FEED_SIZE): Promise<Feed> {
  const rows = await query`
    SELECT v.id, v.published_date, v.cvss_v3_score::numeric AS cvss, v.epss_score::numeric AS epss,
           v.vendors, left(v.search_vector, ${SEARCH_VECTOR_HEAD}) AS sv_head,
           (SELECT array_agg(DISTINCT ven.display_name ORDER BY ven.display_name)
            FROM cve_products cp
            CROSS JOIN LATERAL unnest(cp.product_ids) AS pid
            JOIN products p ON p.id = pid
            JOIN vendors ven ON ven.id = p.vendor_id
            WHERE cp.cve_id = v.id) AS catalog_vendors,
           (k.cve_id IS NOT NULL) AS in_kev
    FROM vulnerabilities v
    LEFT JOIN known_exploited_vulnerabilities k ON k.cve_id = v.id
    WHERE v.cvss_v3_score::numeric >= 9.0
    ORDER BY v.published_date DESC, v.id DESC
    LIMIT ${limit}`;

  return {
    slug: 'critical-cves',
    title: 'WhatCyber: critical CVEs',
    description: 'The latest CVEs with a CVSS v3 base score of 9.0 or higher, with EPSS exploitation probability and whether CISA lists them as exploited.',
    homeUrl: `${SITE_ORIGIN}/cve`,
    items: rows.map((r: any): FeedItem => {
      const cvss = num(r.cvss);
      const epss = num(r.epss);
      // The vendor catalog (one row per CVE) is more complete than the jsonb list on the CVE itself.
      const names = (value: unknown): string[] => (Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string' && v.length > 0) : []);
      const catalog = names(r.catalog_vendors);
      const vendors = (catalog.length ? catalog : names(r.vendors)).slice(0, 5);
      const inKev = r.in_kev === true;
      // The description is only stored inside search_vector, and new CVEs often have no vendor yet,
      // so it is what tells a reader what the flaw is.
      const description = excerptFromSearchVector(r.id, r.sv_head, names(r.vendors));
      const summary = [
        description || null,
        `CVSS v3 ${cvss?.toFixed(1)}, critical.`,
        vendors.length ? `Affected vendors: ${vendors.join(', ')}.` : null,
        epss !== null ? `EPSS ${(epss * 100).toFixed(1)}% chance of exploitation in the next 30 days.` : null,
        inKev ? 'Listed in the CISA Known Exploited Vulnerabilities catalog.' : null,
      ].filter(Boolean).join(' ');
      return {
        url: `${SITE_ORIGIN}/cve/${r.id}`,
        title: `${r.id} (CVSS ${cvss?.toFixed(1)})${vendors.length ? `: ${vendors[0]}` : ''}`,
        summary,
        published: new Date(r.published_date),
        tags: [...vendors, ...(inKev ? ['kev'] : [])],
        data: { cve: r.id, description: description || null, cvss_v3: cvss, epss, vendors, in_kev: inKev, published: new Date(r.published_date).toISOString() },
      };
    }),
  };
}

export async function getFeed(query: Sql, slug: Feed['slug']): Promise<Feed> {
  return slug === 'kev' ? getKevFeed(query) : getCriticalCveFeed(query);
}

// ---- Published copies (R2) ----

const feedKey = (slug: Feed['slug']) => `feeds/${slug}.json`;

/** Writes both feeds to R2. An empty feed is never right, so it keeps the published copy. */
export async function publishFeeds(query: Sql): Promise<number> {
  const feeds = await Promise.all(FEED_SLUGS.map(slug => getFeed(query, slug)));
  const empty = feeds.find(feed => !feed.items.length);
  if (empty) throw new Error(`The ${empty.slug} feed is empty; keeping the published copies`);
  await Promise.all(feeds.map(feed => writePageData(feedKey(feed.slug), feed)));
  return feeds.length;
}

/** The published feed, or null when R2 cannot give it and the caller should use the database. */
export async function readFeed(slug: Feed['slug']): Promise<Feed | null> {
  try {
    const feed = await load<Feed>(feedKey(slug));
    if (!feed) throw new Error('not published');
    return { ...feed, items: feed.items.map(item => ({ ...item, published: new Date(item.published) })) };
  } catch (error) {
    console.error(`[feeds] ${slug} unavailable in R2, using the database:`, error);
    return null;
  }
}

// ---- Rendering ----

// Characters XML 1.0 cannot carry are dropped, the five special ones are escaped.
function xml(text: string): string {
  return text
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]/g, '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');
}

/** The feed's own time: its newest item, so an unchanged feed produces an identical document. */
function feedUpdated(feed: Feed): Date {
  return feed.items.reduce((latest, item) => (item.published > latest ? item.published : latest), new Date(0));
}

export function renderRss(feed: Feed): string {
  const self = `${SITE_ORIGIN}${feedPath(feed.slug, 'xml')}`;
  const items = feed.items.map(item => `
    <item>
      <title>${xml(item.title)}</title>
      <link>${xml(item.url)}</link>
      <guid isPermaLink="true">${xml(item.url)}</guid>
      <pubDate>${item.published.toUTCString()}</pubDate>
      <description>${xml(item.summary)}</description>${item.tags.map(tag => `
      <category>${xml(tag)}</category>`).join('')}
    </item>`).join('');

  return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">
  <channel>
    <title>${xml(feed.title)}</title>
    <link>${xml(feed.homeUrl)}</link>
    <description>${xml(feed.description)}</description>
    <language>en</language>
    <copyright>${xml(FEED_ATTRIBUTION)}</copyright>
    <lastBuildDate>${feedUpdated(feed).toUTCString()}</lastBuildDate>
    <ttl>${FEED_CACHE_SECONDS / 60}</ttl>
    <atom:link href="${xml(self)}" rel="self" type="application/rss+xml" />${items}
  </channel>
</rss>
`;
}

/** JSON Feed 1.1 (https://www.jsonfeed.org/version/1.1/). Our own fields sit under "_whatcyber". */
export function renderJsonFeed(feed: Feed): string {
  return JSON.stringify({
    version: 'https://jsonfeed.org/version/1.1',
    title: feed.title,
    home_page_url: feed.homeUrl,
    feed_url: `${SITE_ORIGIN}${feedPath(feed.slug, 'json')}`,
    description: feed.description,
    language: 'en',
    _whatcyber: { attribution: FEED_ATTRIBUTION, docs: `${SITE_ORIGIN}/feeds` },
    items: feed.items.map(item => ({
      id: item.url,
      url: item.url,
      title: item.title,
      content_text: item.summary,
      date_published: item.published.toISOString(),
      tags: item.tags,
      _whatcyber: item.data,
    })),
  }, null, 2) + '\n';
}

// ---- Rate limit ----

// Only for requests that fall back to the database: counting the others would wake it for nothing.
export const FEED_LIMITS: Limit[] = [
  { name: 'feed-ip-minute', max: FEED_LIMIT_PER_MINUTE, windowSeconds: 60 },
  { name: 'feed-ip-hour', max: FEED_LIMIT_PER_HOUR, windowSeconds: 3600 },
];

interface Executor { execute(query: SQL): Promise<{ rows: any[] }> }

export type FeedLimitResult = { blocked: false } | { blocked: true; retryAfter: number };

/** Counts a request against the IP. If the counters cannot be read the request is let through. */
export async function checkFeedRateLimit(dbOrGetDb: Executor | (() => Executor), ip: string): Promise<FeedLimitResult> {
  try {
    const db = typeof dbOrGetDb === 'function' ? dbOrGetDb() : dbOrGetDb;
    const results = await hit(db, `ip:${hashIp(ip)}`, FEED_LIMITS);
    if (Math.random() < 0.005) pruneOldWindows(db).catch(error => console.error('[feeds] rate limit cleanup failed', error));
    const blocked = results.filter(r => r.exceeded);
    return blocked.length ? { blocked: true, retryAfter: Math.max(...blocked.map(r => r.resetSeconds)) } : { blocked: false };
  } catch (error) {
    console.error('[feeds] counters unavailable, allowing request', error);
    return { blocked: false };
  }
}
