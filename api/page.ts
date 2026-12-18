import type { VercelRequest, VercelResponse } from '@vercel/node';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { neon } from '@neondatabase/serverless';
import { DEFAULT_DESCRIPTION, DEFAULT_TITLE, canonicalFor, isNoindexPath } from '../client/src/lib/seo-core.js';
import { CARD_COVER, POST_COVER, coverImageUrl } from '../client/src/lib/cover-image.js';
import { showDrafts } from '../client/src/lib/actor-profile.js';
import { getRansomwareHub } from '../server/services/ransomware-hub.js';
import { getKevReport, getKevReportIndex } from '../server/services/kev-report.js';
import { readPatchTuesdayIndex, readPatchTuesdayReport } from '../server/services/patch-tuesday.js';
import { injectHead } from '../server/services/head-inject.js';
import { getCweHub, getCweIndex, getProductHub, getHubCweIds, getHubVendorSlugs, getVendorHub, getVendorIndex } from '../server/services/hub-data.js';
import { injectBody, stripBody } from '../server/services/page-body.js';
import { resolvePageHead, type PageData } from '../server/services/page-head.js';
import { getCvePageBody, loadHubs } from '../server/services/cve-page-data.js';
import * as snapshots from '../server/services/page-snapshots.js';
import { actorBody, actorsPage, loadActorDetail, loadActorList } from '../server/services/actor-detail.js';

/**
 * Serves the app's HTML for public pages with the right <head> tags for the URL requested, and a
 * real 404 for records that do not exist. vercel.json routes the page URLs here; the browser then
 * loads the same React app as before.
 *
 * Whatever goes wrong with the data (database or CMS down), the page must still load, so the failure
 * falls back to the app with neutral tags for the URL, status 200, and is never cached.
 */

let cachedShell: string | null = null;

async function loadShell(host: string | undefined): Promise<string> {
  if (cachedShell) return cachedShell;

  // The build output is bundled into this function (includeFiles in vercel.json).
  try {
    // index.html carries the landing page copy; other pages start from the bare shell.
    cachedShell = stripBody(readFileSync(path.join(process.cwd(), 'dist', 'public', 'index.html'), 'utf8'));
    return cachedShell;
  } catch {
    // Fall back to the static copy of the same file.
  }

  const response = await fetch(`https://${host}/index.html`);
  if (!response.ok) throw new Error(`Could not load index.html (${response.status})`);
  cachedShell = stripBody(await response.text());
  return cachedShell;
}

// Pages are read from R2, so crawlers do not keep the database awake. The database is the fallback.
async function stored<T>(what: string, read: () => Promise<T>, fromDatabase: () => Promise<T>): Promise<T> {
  try {
    return await read();
  } catch (error) {
    console.error(`Using the database for ${what}:`, error);
    return fromDatabase();
  }
}

function createDataSource(): PageData {
  const sql = () => {
    if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is not set');
    return neon(process.env.DATABASE_URL);
  };

  // Loaded on demand, not at the top: only blog pages need the CMS client, and importing it costs
  // 200 to 500 ms of cold start that every other page would pay.
  const cms = async () => {
    const [{ createClient }, { createImageUrlBuilder }] = await Promise.all([import('@sanity/client'), import('@sanity/image-url')]);
    const client = createClient({ projectId: '0odjb7zx', dataset: 'production', useCdn: true, apiVersion: '2024-01-01' });
    return { client, imageBuilder: createImageUrlBuilder(client) };
  };

  return {
    async getCve(cveId) {
      // From R2, so crawlers working through the CVE pages do not keep the database awake.
      try {
        return await getCvePageBody(cveId);
      } catch (error) {
        console.error(`Using the database for ${cveId}:`, error);
      }
      const query = sql();
      const [kevRows, vulnRows, actorRows] = await Promise.all([
        query`SELECT vendor_project, product, vulnerability_name, date_added, short_description, required_action, due_date,
                     known_ransomware_campaign_use, notes
              FROM known_exploited_vulnerabilities WHERE cve_id = ${cveId}`,
        query`SELECT published_date, last_modified_date, vuln_status, cvss_v3_score, cvss_v3_severity, cvss_v2_score,
                     cvss_v2_severity, cvss_vector, epss_score, weaknesses, vendors, has_r2_backing
              FROM vulnerabilities WHERE id = ${cveId}`,
        // Threat actors named in the news articles that name this CVE (an inference, labelled as such).
        query`SELECT tg.id, tg.slug, tg.name, count(DISTINCT ac.article_url)::int AS mentions
              FROM article_cves ac
              JOIN article_threat_groups atg ON atg.article_id = ac.article_id
              JOIN threat_groups tg ON tg.id = atg.threat_group_id
              WHERE ac.cve_id = ${cveId}
              GROUP BY tg.id, tg.slug, tg.name
              ORDER BY mentions DESC, tg.name
              LIMIT 8`.catch(() => []),
      ]);
      const k = kevRows[0] as any;
      const v = vulnRows[0] as any;
      if (!k && !v) return null;

      // The description, references and product list of many CVEs live in storage, not the database.
      let stored: any = null;
      if (v?.has_r2_backing) {
        try {
          const { fetchCveFromR2 } = await import('../server/services/r2.js');
          stored = await Promise.race([
            fetchCveFromR2(cveId),
            new Promise<null>((resolve) => setTimeout(() => resolve(null), 2500)),
          ]);
        } catch {
          stored = null;
        }
      }

      const num = (value: unknown) => (value === null || value === undefined || value === '' ? null : Number(value));
      const list = (value: unknown) => (Array.isArray(value) ? value : []);

      // Links to the vendor and weakness hubs that exist for this CVE (WHA-24). Best effort.
      const vendorList = list(v?.vendors) as string[];
      const weaknessList = (list(v?.weaknesses).length ? list(v?.weaknesses) : list(stored?.weaknesses)) as string[];
      const [vendorHubs, cweHubIds] = await Promise.all([
        getHubVendorSlugs(query, vendorList.slice(0, 5)).catch(() => []),
        getHubCweIds(query, weaknessList).catch(() => []),
      ]);

      return {
        id: cveId,
        vendorHubs,
        cweHubIds,
        actors: (actorRows as any[]).map((a) => ({ id: a.id, slug: a.slug ?? null, name: a.name })),
        kev: k
          ? {
              vendorProject: k.vendor_project,
              product: k.product,
              vulnerabilityName: k.vulnerability_name,
              dateAdded: k.date_added,
              shortDescription: k.short_description,
              requiredAction: k.required_action,
              dueDate: k.due_date,
              knownRansomwareCampaignUse: k.known_ransomware_campaign_use,
              notes: k.notes,
            }
          : null,
        nvd: v
          ? {
              publishedDate: v.published_date,
              lastModifiedDate: v.last_modified_date,
              status: v.vuln_status ?? null,
              cvssV3Score: num(stored?.cvssV3Score ?? v.cvss_v3_score),
              cvssV3Severity: stored?.cvssV3Severity ?? v.cvss_v3_severity ?? null,
              cvssV2Score: num(stored?.cvssV2Score ?? v.cvss_v2_score),
              cvssV2Severity: stored?.cvssV2Severity ?? v.cvss_v2_severity ?? null,
              cvssVector: stored?.cvssVector ?? stored?.cvss_vector ?? v.cvss_vector ?? null,
              epssScore: num(v.epss_score),
              weaknesses: list(v.weaknesses).length ? list(v.weaknesses) : list(stored?.weaknesses),
              vendors: list(v.vendors),
              // False when the stored text should exist but could not be read (timeout); then the page
              // is not judged by its text (WHA-23).
              contentKnown: !v?.has_r2_backing || stored !== null,
              description: typeof stored?.description === 'string' ? stored.description : '',
              affectedProducts: list(stored?.affectedProducts),
              references: list(stored?.references).length ? list(stored?.references) : list(stored?.referenceUrls),
            }
          : null,
      };
    },

    async getActor(idOrSlug) {
      const actor = await stored(`actor ${idOrSlug}`, () => snapshots.readActor(idOrSlug), () => loadActorDetail(sql(), idOrSlug));
      return actor && actorBody(actor);
    },

    async getKevPage(page, pageSize) {
      try {
        return await snapshots.readKevPage(page, pageSize);
      } catch (error) {
        console.error('Using the database for the KEV catalog:', error);
      }
      const query = sql();
      const [countRows, vendorRows, rows] = await Promise.all([
        query`SELECT count(*)::int AS total FROM known_exploited_vulnerabilities`,
        query`SELECT vendor_project, count(*)::int AS count FROM known_exploited_vulnerabilities
              GROUP BY vendor_project ORDER BY count DESC, vendor_project LIMIT 10`,
        query`SELECT cve_id, vendor_project, product, vulnerability_name, date_added, short_description,
                     known_ransomware_campaign_use
              FROM known_exploited_vulnerabilities
              ORDER BY date_added DESC, cve_id DESC
              LIMIT ${pageSize} OFFSET ${(page - 1) * pageSize}`,
      ]);
      const total = Number((countRows[0] as any)?.total ?? 0);
      return {
        page,
        total,
        totalPages: Math.max(1, Math.ceil(total / pageSize)),
        topVendors: (vendorRows as any[]).map((v) => ({ vendor: v.vendor_project, count: Number(v.count) })),
        entries: (rows as any[]).map((r) => ({
          cveId: r.cve_id,
          vendorProject: r.vendor_project,
          product: r.product,
          vulnerabilityName: r.vulnerability_name,
          dateAdded: r.date_added,
          shortDescription: r.short_description,
          knownRansomwareCampaignUse: r.known_ransomware_campaign_use,
        })),
      };
    },

    async getActorsPage(page, pageSize) {
      const actors = await stored('the actor list', snapshots.readActorList, () => loadActorList(sql(), showDrafts(process.env.VERCEL_ENV)));
      return actorsPage(actors, page, pageSize);
    },

    async getLatestCves(limit) {
      return stored('the latest CVEs', () => snapshots.readLatestCves(limit), () => snapshots.queryLatestCves(sql(), limit));
    },

    async getLatestArticles(limit) {
      return stored('the latest articles', () => snapshots.readLatestArticles(limit), () => snapshots.queryLatestArticles(sql(), limit));
    },

    async getKevReport(month) {
      // A month that has just ended is not in storage until the nightly job. Other unknown months cost no query.
      return (await snapshots.readKevReport(month).catch(() => null)) ?? getKevReport(sql(), month);
    },

    async getKevReportIndex() {
      return stored('the KEV report list', snapshots.readKevReportIndex, () => getKevReportIndex(sql()));
    },

    // Patch Tuesday reports come from R2 only, so crawlers never reach the database (WHA-27).
    async getPatchTuesdayReport(month) {
      return readPatchTuesdayReport(month);
    },

    async getPatchTuesdayIndex() {
      return readPatchTuesdayIndex();
    },

    async getRansomwareHub() {
      return stored('the ransomware groups', snapshots.readRansomwareHub, () => getRansomwareHub(sql()));
    },

    async getVendorIndex() {
      return stored('the vendor list', async () => (await loadHubs()).vendors, () => getVendorIndex(sql()));
    },
    async getCweIndex() {
      return stored('the CWE list', async () => (await loadHubs()).cwes, () => getCweIndex(sql()));
    },
    async getVendorHub(slug) {
      return stored(`vendor ${slug}`, () => snapshots.readVendorHub(slug), () => getVendorHub(sql(), slug));
    },
    async getCweHub(id) {
      return stored(id, () => snapshots.readCweHub(id), () => getCweHub(sql(), id));
    },
    async getProductHub(vendor, product) {
      return stored(`product ${vendor}/${product}`, () => snapshots.readProductHub(vendor, product), () => getProductHub(sql(), vendor, product));
    },

    async getSources() {
      return stored('the sources', snapshots.readSources, () => snapshots.querySources(sql()));
    },

    async listPosts() {
      const sanity = await cms();
      const posts = await sanity.client.fetch(
        `*[_type == "post" && defined(slug.current)] | order(publishedAt desc) [0...50] { title, "slug": slug.current, excerpt, mainImage, publishedAt, "authorName": author->name }`
      );
      // Only the first post's cover is shown in the server copy: it is what a visitor sees first.
      return posts.map(({ mainImage, ...post }: any, index: number) => ({
        ...post,
        coverUrl: index === 0 && mainImage ? coverImageUrl(sanity.imageBuilder.image(mainImage), CARD_COVER) : null,
      }));
    },

    async getPost(slug) {
      const { client: sanity, imageBuilder } = await cms();
      const post = await sanity.fetch(
        `*[_type == "post" && slug.current == $slug][0] { title, seoTitle, seoDescription, excerpt, mainImage, publishedAt, _updatedAt, "authorName": author->name, "categories": categories[]->title, "body": body[]{ ..., _type == "image" => { "url": asset->url } } }`,
        { slug }
      );
      if (!post) return null;
      return {
        title: post.title,
        seoTitle: post.seoTitle,
        seoDescription: post.seoDescription,
        excerpt: post.excerpt,
        imageUrl: post.mainImage ? imageBuilder.image(post.mainImage).width(1200).height(630).url() : null,
        coverUrl: post.mainImage ? coverImageUrl(imageBuilder.image(post.mainImage), POST_COVER) : null,
        publishedAt: post.publishedAt,
        updatedAt: post._updatedAt,
        authorName: post.authorName,
        categories: post.categories,
        body: post.body,
      };
    },
  };
}

// Pages whose data changes at most daily.
const SLOW_SECTIONS = /^\/(threat-actors|vendors|cwe|reports|ransomware-groups)(\/|$)/;

const CACHE = {
  found: 'public, s-maxage=3600, stale-while-revalidate=86400',
  slow: 'public, s-maxage=21600, stale-while-revalidate=86400',
  notFound: 'public, s-maxage=60',
  fallback: 'no-store',
};

export default async function handler(req: VercelRequest, res: VercelResponse) {
  const requestUrl = new URL(req.url!, `https://${req.headers.host}`);
  const pathname = requestUrl.pathname;
  // The visitor's own query keys that change what a page shows (the rewrite adds others, which are not passed on).
  const searchParams = new URLSearchParams();
  for (const key of ['page', 'source', 'search', 'view']) {
    const value = requestUrl.searchParams.get(key);
    if (value !== null) searchParams.set(key, value);
  }
  const search = `?${searchParams.toString()}`;

  let shell: string;
  try {
    shell = await loadShell(req.headers.host);
  } catch (error) {
    console.error('Page shell unavailable:', error);
    return res.status(502).send('Temporarily unavailable');
  }

  res.setHeader('Content-Type', 'text/html; charset=utf-8');

  try {
    const head = await resolvePageHead(pathname, createDataSource(), search);
    if (head.status === 301 && head.redirect) {
      // Keep the visitor's own query string, but not the parameters Vercel adds when it rewrites
      // /cve/:id to this function (route, section, id, vendor, product, tool and variant).
      const query = new URL(req.url!, 'https://placeholder.invalid').searchParams;
      query.delete('route');
      query.delete('vendor');
      query.delete('product');
      query.delete('section');
      query.delete('id');
      query.delete('tool');
      query.delete('variant');
      const search = query.toString();
      res.setHeader('Cache-Control', CACHE.found);
      res.setHeader('Location', `${head.redirect}${search ? `?${search}` : ''}`);
      return res.status(301).send('');
    }
    res.setHeader('Cache-Control', head.status === 404 ? CACHE.notFound : SLOW_SECTIONS.test(pathname) ? CACHE.slow : CACHE.found);
    const html = injectHead(shell, head);
    return res.status(head.status).send(head.body ? injectBody(html, head.body) : html);
  } catch (error) {
    // Database or CMS problem: serve the app with neutral tags for this URL (the shell itself carries
    // the landing page's tags, which would be wrong here), and do not cache the answer.
    console.error(`Head tags unavailable for ${pathname}:`, error);
    res.setHeader('Cache-Control', CACHE.fallback);
    return res.status(200).send(
      injectHead(shell, {
        title: DEFAULT_TITLE,
        description: DEFAULT_DESCRIPTION,
        canonical: canonicalFor(pathname),
        noindex: isNoindexPath(pathname),
      })
    );
  }
}
