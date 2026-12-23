import { publishedProfile, showDrafts } from '../../client/src/lib/actor-profile.js';
import { availableMonths } from '../../client/src/lib/kev-report.js';
import type { RansomwareHub } from '../../client/src/lib/ransomware.js';
import { UUID_PATTERN } from '../../client/src/lib/urls.js';
import { actorsPage, loadActorDetail, loadActorList, type ActorDetail, type ActorListRow } from './actor-detail.js';
import { load, loadKev, type PageApiResponse } from './cve-page-data.js';
import type { DashboardOverview } from '../../shared/dashboard.js';
import { getCweHub, getCweIndex, getProductHub, getVendorHub, getVendorIndex, type CweHub, type ProductHub, type Sql, type VendorHub } from './hub-data.js';
import { getKevReport, getKevReportIndex, type KevReportIndexRow } from './kev-report.js';
import type { CveHubData, FeedArticle, KevHubData } from './page-body.js';
import { readPageData, writePageData } from './r2.js';
import { getRansomwareHub } from './ransomware-hub.js';

// The vendor, weakness, product, threat actor and report pages, read from R2 instead of Postgres.
//
// Crawlers open about a thousand of these a day, spread evenly, so Neon never got the five idle minutes
// it needs to suspend. The data changes daily at most, so the nightly hub job (/api/cron/refresh-hub-stats)
// writes every page's data to page-data/pages/. The three lists that change faster are written by the jobs
// that change them: latest-cves (the NVD sync), latest-articles and sources (the feed fetch).
// scripts/publish_page_snapshots.ts writes everything at once. See also cve-page-data.ts.
//
// manifest.json names every page that exists, so an unknown address is a 404 without asking Postgres. Reads
// throw when a file is missing or R2 is down, and the caller then uses the database.

interface Manifest { updatedAt: string; pages: string[] }

const MANIFEST_KEY = 'pages/manifest.json';
const fileKey = (page: string) => `pages/${page}.json`;

const vendorPage = (slug: string) => `vendor/${slug}`;
const cwePage = (id: string) => `cwe/${id}`;
const productPage = (vendor: string, product: string) => `product/${vendor}/${product}`;
const actorPage = (key: string) => `actor/${key}`;
const reportPage = (month: string) => `kev-report/${month}`;

export interface SourceRow { name: string; url: string }

// ---------------------------------------------------------------------------------------------
// Reading

async function readFile<T>(page: string): Promise<T> {
  const value = await load<T>(fileKey(page));
  if (value === null) throw new Error(`page-data/${fileKey(page)} has not been published`);
  return value;
}

// null: there is no such page.
async function readPage<T>(page: string): Promise<T | null> {
  const manifest = await load<Manifest>(MANIFEST_KEY);
  if (!manifest) throw new Error(`page-data/${MANIFEST_KEY} has not been published`);
  return manifest.pages.includes(page) ? readFile<T>(page) : null;
}

export const readVendorHub = (slug: string) => readPage<VendorHub>(vendorPage(slug));
export const readCweHub = (id: string) => readPage<CweHub>(cwePage(id));
export const readProductHub = (vendor: string, product: string) => readPage<ProductHub>(productPage(vendor, product));
export const readKevReport = (month: string) => readPage<NonNullable<Awaited<ReturnType<typeof getKevReport>>>>(reportPage(month));
export const readKevReportIndex = () => readFile<KevReportIndexRow[]>('kev-reports');
export const readRansomwareHub = () => readFile<RansomwareHub>('ransomware-groups');
export const readActorList = () => readFile<ActorListRow[]>('actors');
export const readSources = () => readFile<SourceRow[]>('sources');
export const readDashboard = () => readFile<DashboardOverview>('dashboard');
export const readLatestArticles = async (limit: number) => (await readFile<FeedArticle[]>('latest-articles')).slice(0, limit);
export const readLatestCves = async (limit: number): Promise<CveHubData> => {
  const latest = await readFile<CveHubData>('latest-cves');
  return { ...latest, entries: latest.entries.slice(0, limit) };
};

export async function readActor(idOrSlug: string): Promise<ActorDetail | null> {
  const wanted = idOrSlug.toLowerCase();
  if (!UUID_PATTERN.test(wanted)) return readPage<ActorDetail>(actorPage(wanted));
  const actor = (await readActorList()).find((a) => a.id === wanted);
  return actor ? readPage<ActorDetail>(actorPage(actor.slug ?? actor.id)) : null;
}

/** One page of the KEV catalog, newest first, from the file the daily KEV sync writes. */
export async function readKevPage(page: number, pageSize: number): Promise<KevHubData> {
  const entries = Object.entries((await loadKev()).entries);
  entries.sort(([a, x], [b, y]) => y.dateAdded.localeCompare(x.dateAdded) || b.localeCompare(a));
  const vendors = new Map<string, number>();
  for (const [, entry] of entries) vendors.set(entry.vendorProject, (vendors.get(entry.vendorProject) ?? 0) + 1);
  return {
    page,
    total: entries.length,
    totalPages: Math.max(1, Math.ceil(entries.length / pageSize)),
    topVendors: [...vendors].map(([vendor, count]) => ({ vendor, count })).sort((a, b) => b.count - a.count || a.vendor.localeCompare(b.vendor)).slice(0, 10),
    entries: entries.slice((page - 1) * pageSize, page * pageSize).map(([cveId, entry]) => ({ cveId, ...entry })),
  };
}

const HOUR = 'public, s-maxage=3600, stale-while-revalidate=86400';

// The requests those pages make from the browser. Returns null for any other path, and when R2 cannot
// answer, so the caller falls through to the database handlers.
export async function snapshotApiResponse(pathname: string, method: string | undefined, query: Record<string, unknown> = {}): Promise<PageApiResponse | null> {
  if (method !== 'GET') return null;
  const path = pathname.replace(/\/+$/, '');
  const answer = (body: unknown, missing = 'Not found'): PageApiResponse =>
    body === null ? { status: 404, cache: 'public, s-maxage=60', body: { error: missing, message: missing } } : { status: 200, cache: HOUR, body };
  try {
    const hub = path.match(/^\/api\/hubs\/(vendors|cwe|products)\/([a-z0-9-]+)(?:\/([a-z0-9-]+))?$/i);
    if (hub) {
      const [, kind, id, product] = hub;
      if (kind === 'products' && product) return answer(await readProductHub(id.toLowerCase(), product.toLowerCase()));
      if (kind === 'vendors' && !product) return answer(await readVendorHub(id.toLowerCase()));
      if (kind === 'cwe' && !product) return answer(await readCweHub(id.toUpperCase()));
      return null;
    }
    if (path === '/api/stats/overview') return answer(await readDashboard());
    if (path === '/api/hubs/kev-reports') return answer(await readKevReportIndex());
    if (path === '/api/hubs/ransomware-groups') return answer(await readRansomwareHub());
    const report = path.match(/^\/api\/hubs\/kev-report\/(\d{4}-\d{2})$/);
    if (report) {
      // A month that has just ended is not written until the nightly job, so leave misses to the database.
      const found = await readKevReport(report[1]);
      return found && answer(found);
    }

    const actor = path.match(/^\/api\/threat-groups\/([a-z0-9-]+)$/i);
    if (actor && actor[1] !== 'search') {
      const found = await readActor(actor[1]);
      // The written profile (WHA-20) is decided here so unreviewed drafts never reach production.
      return answer(found && { ...found, profile: publishedProfile(found.slug, showDrafts(process.env.VERCEL_ENV)) }, 'Threat group not found');
    }
    if (path === '/api/threat-groups' && !query.search) {
      const page = query.page === undefined ? 1 : Number(query.page);
      const limit = query.limit === undefined ? 20 : Number(query.limit);
      if (!Number.isInteger(page) || !Number.isInteger(limit) || page < 1 || limit < 1 || limit > 100) return null;
      const { total, totalPages, entries } = actorsPage(await readActorList(), page, limit);
      return answer({ data: entries.map(({ snippet: _, ...row }: any) => row), pagination: { page, limit, total, totalPages } });
    }
  } catch (error) {
    console.error(`[page-snapshots] falling back to the database for ${path}:`, error);
  }
  return null;
}

// ---------------------------------------------------------------------------------------------
// Queries for the lists that have no service of their own

export const LATEST_CVES = 50;
export const LATEST_ARTICLES = 20;

export async function queryLatestCves(query: Sql, limit: number): Promise<CveHubData> {
  const [count, rows] = await Promise.all([
    query`SELECT count(*)::int AS total FROM vulnerabilities`,
    query`SELECT id, published_date, cvss_v3_severity, cvss_v3_score, vendors FROM vulnerabilities ORDER BY published_date DESC, id DESC LIMIT ${limit}`,
  ]);
  return {
    total: Number(count[0]?.total ?? 0),
    entries: rows.map((r) => ({
      id: r.id,
      publishedDate: r.published_date,
      severity: r.cvss_v3_severity,
      score: r.cvss_v3_score === null || r.cvss_v3_score === undefined ? null : Number(r.cvss_v3_score),
      vendors: Array.isArray(r.vendors) ? r.vendors : [],
    })),
  };
}

export async function queryLatestArticles(query: Sql, limit: number): Promise<FeedArticle[]> {
  const rows = await query`SELECT title, summary, url, source, threat_level, to_char(published_at, 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS published
                           FROM articles ORDER BY published_at DESC LIMIT ${limit}`;
  return rows.map((r) => ({ title: r.title, summary: r.summary, url: r.url, source: r.source, threatLevel: r.threat_level ?? null, publishedAt: r.published }));
}

export async function querySources(query: Sql): Promise<SourceRow[]> {
  return (await query`SELECT name, url FROM rss_sources WHERE is_active = true ORDER BY name`).map((r) => ({ name: r.name, url: r.url }));
}

// ---------------------------------------------------------------------------------------------
// Publishing

const write = (page: string, data: unknown) => writePageData(fileKey(page), data);

export async function publishLatestCves(query: Sql): Promise<number> {
  const latest = await queryLatestCves(query, LATEST_CVES);
  if (!latest.entries.length) throw new Error('No CVEs found; keeping the published copy');
  await write('latest-cves', latest);
  return latest.entries.length;
}

export async function publishFeedLists(query: Sql): Promise<number> {
  const [articles, sources] = await Promise.all([queryLatestArticles(query, LATEST_ARTICLES), querySources(query)]);
  if (!articles.length || !sources.length) throw new Error('No articles or sources found; keeping the published copy');
  await Promise.all([write('latest-articles', articles), write('sources', sources)]);
  return articles.length;
}

export interface PublishResult { pages: number; failed: string[] }

/** Writes every vendor, weakness, product, actor and report page. A page that fails keeps its old copy. */
export async function publishPages(query: Sql, now = new Date()): Promise<PublishResult> {
  const [vendors, cwes, products, actors] = await Promise.all([
    getVendorIndex(query),
    getCweIndex(query),
    query`SELECT vendor_slug, product_slug FROM product_stats`,
    // This file is what production serves, so no drafts whatever environment writes it.
    loadActorList(query, false),
  ]);
  if (!vendors.length || !cwes.length || !products.length || !actors.length) throw new Error('A page list is empty; keeping the published copies');

  const jobs: [string, () => Promise<unknown>][] = [
    ...vendors.map((v): [string, () => Promise<unknown>] => [vendorPage(v.slug), () => getVendorHub(query, v.slug)]),
    ...cwes.map((c): [string, () => Promise<unknown>] => [cwePage(c.id), () => getCweHub(query, c.id)]),
    ...products.map((p): [string, () => Promise<unknown>] => [productPage(p.vendor_slug, p.product_slug), () => getProductHub(query, p.vendor_slug, p.product_slug)]),
    ...actors.map((a): [string, () => Promise<unknown>] => [actorPage(a.slug ?? a.id), () => loadActorDetail(query, a.slug ?? a.id)]),
    ...availableMonths(now).map((month): [string, () => Promise<unknown>] => [reportPage(month), () => getKevReport(query, month, now)]),
    ['actors', async () => actors],
    ['kev-reports', () => getKevReportIndex(query, now)],
    ['ransomware-groups', () => getRansomwareHub(query, false)],
  ];

  const written: string[] = [];
  const failed: string[] = [];
  let next = 0;
  await Promise.all(Array.from({ length: 10 }, async () => {
    while (next < jobs.length) {
      const [page, build] = jobs[next++];
      try {
        const data = await build();
        if (data === null) throw new Error('no data');
        await write(page, data);
        written.push(page);
      } catch (error) {
        console.error(`[page-snapshots] could not publish ${page}:`, error);
        failed.push(page);
      }
    }
  }));

  // Last, so it never names a page that has no file. Failed pages stay listed if they have an older copy.
  const before = failed.length ? (await readPageData<Manifest>(MANIFEST_KEY))?.pages ?? [] : [];
  const pages = [...written, ...failed.filter((page) => before.includes(page))].sort();
  await writePageData(MANIFEST_KEY, { updatedAt: now.toISOString(), pages } satisfies Manifest);
  return { pages: written.length, failed };
}
