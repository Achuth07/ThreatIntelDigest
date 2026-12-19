/**
 * Decides, for a page URL, which <head> tags the server writes into the HTML and which HTTP status
 * it answers with. Pure logic over an injected data source, so it can be tested without a database.
 *
 * Titles and descriptions come from the same helpers the app uses (client/src/lib/seo-text.ts,
 * page-meta.ts), so what a link-preview crawler sees matches what the browser shows after
 * JavaScript runs. A record that does not exist answers 404, which only the server can know.
 */

import {
  DEFAULT_DESCRIPTION,
  DEFAULT_TITLE,
  SITE_URL,
  canonicalFor,
  isNoindexPath,
} from '../../client/src/lib/seo-core.js';
import { NOT_FOUND_META, pagedMeta, STATIC_PAGE_META } from '../../client/src/lib/page-meta.js';
import { actorSeo, cveSeo, cweSeo, productSeo, vendorSeo } from '../../client/src/lib/seo-text.js';
import { CWE_HUB, CWE_ID_PATTERN, UUID_PATTERN, VENDORS_HUB, actorUrl, cveUrl, cweUrl, productUrl, vendorUrl } from '../../client/src/lib/urls.js';
import type { CweHub, CweIndexRow, ProductHub, VendorHub, VendorIndexRow } from './hub-data.js';
import { MIN_CVES_FOR_INDEX } from './hub-data.js';
import { KEV_FAQ } from '../../client/src/lib/kev-content.js';
import { CVSS4_LEGACY_PATH, CVSS_TOOL_PATH, CVSS_VERSION_SLUGS, CVSS_VIEW_TEXT, cvssPath, faqFor, isCvssVersionSlug, type CvssView } from '../../client/src/lib/cvss-content.js';
import { EXPOSURE_FAQ, EXPOSURE_META, EXPOSURE_TOOL_PATH } from '../../client/src/lib/exposure-content.js';
import { PATCH_TUESDAY_PATH, formatDay as patchDay, isMonthSlug as isPatchMonth, patchTuesdayMeta, patchTuesdayReportPath, type PatchTuesdayIndexRow, type PatchTuesdayReport } from '../../client/src/lib/patch-tuesday.js';
import { KEV_REPORT_PATH, isMonthSlug, monthLabel, monthRange, reportMeta, reportPath, type KevReport } from '../../client/src/lib/kev-report.js';
import type { KevReportIndexRow } from './kev-report.js';
import { ogCardForPath, ogImageForPath } from '../../client/src/lib/og-image.js';
import { GUIDES_PATH, findGuide, guideMeta, guidePath, GUIDE_AUTHOR, authorMeta, authorPath, findAuthor } from '../../client/src/lib/guides.js';
import { GLOSSARY_PATH, findTerm, termHeading, termMeta, termPath } from '../../client/src/lib/glossary.js';
import { RANSOMWARE_FAQ } from '../../client/src/lib/ransomware-content.js';
import type { RansomwareHub } from '../../client/src/lib/ransomware.js';
import { PRIORITISE_FAQ, PRIORITISE_META, PRIORITISE_TOOL_PATH } from '../../client/src/lib/prioritise-content.js';
import { profileDescription, publishedProfile, showDrafts, type ActorFacts } from '../../client/src/lib/actor-profile.js';
import { kevReportJsonLd, actorJsonLd, blogPostJsonLd, cveJsonLd, hubJsonLd, landingJsonLd, glossaryTermJsonLd, guideJsonLd, authorJsonLd, aboutJsonLd } from '../../client/src/lib/jsonld.js';
import type { HeadTags } from './head-inject.js';
import { DOCS_ROOT, REFERENCE_META, REFERENCE_PATH, docTitle, findDocPage } from '../../client/src/lib/docs/meta.js';
import { renderActorBody, renderActorsHubBody, renderCveBody, renderCveHubBody, renderCvssToolBody, renderExposureToolBody, renderPrioritiseToolBody, renderRansomwareHubBody, renderKevReportBody, renderKevReportIndexBody, renderGlossaryIndexBody, renderGlossaryTermBody, renderGuidesIndexBody, renderGuideBody, renderAuthorBody, renderPatchTuesdayBody, renderPatchTuesdayIndexBody, renderCweHubBody, renderCweIndexBody, renderFeedBody, renderFeedsBody, renderKevHubBody, renderLandingBody, renderAboutBody, renderBlogIndexBody, renderBlogPostBody, renderContactBody, renderPrivacyBody, renderSourcesBody, renderTermsBody, renderProductHubBody, renderVendorHubBody, renderVendorsIndexBody, renderDocBody, renderReferenceBody, type ActorBodyData, type ActorsHubData, type BlogListItem, type BlogPostBodyData, type CveBodyData, type FeedArticle, type CveHubData, type KevHubData } from './page-body.js';

export interface PageHead extends HeadTags {
  status: 200 | 301 | 404;
  /** Where a 301 sends the visitor. */
  redirect?: string;
  /** Readable page content written into the HTML (see page-body.ts). */
  body?: string;
}

export interface PageData {
  /**
   * Everything the CVE page shows: the KEV entry and the NVD record, with the description and
   * references read from storage when they live there. null = no such CVE. Throws only when the
   * data source itself fails.
   */
  getCve(cveId: string): Promise<CveBodyData | null>;
  /** Looks a threat actor up by slug or by id (the old address). */
  getActor(idOrSlug: string): Promise<ActorBodyData | null>;
  /** One page of the KEV catalog, newest first. Throws only when the data source itself fails. */
  getKevPage(page: number, pageSize: number): Promise<KevHubData>;
  /** The newest news articles, for the threat feed page. */
  getLatestArticles(limit: number): Promise<FeedArticle[]>;
  /** The top vendors and CWEs (vendor_stats, cwe_stats) and the hub behind each (WHA-24). */
  getVendorIndex(): Promise<VendorIndexRow[]>;
  getCweIndex(): Promise<CweIndexRow[]>;
  getVendorHub(slug: string): Promise<VendorHub | null>;
  getCweHub(id: string): Promise<CweHub | null>;
  getProductHub(vendorSlug: string, productSlug: string): Promise<ProductHub | null>;
  /** A monthly KEV report, or null when there is none for that month (WHA-30). */
  getKevReport(month: string): Promise<KevReport | null>;
  getKevReportIndex(): Promise<KevReportIndexRow[]>;
  /** A monthly Patch Tuesday report read from storage, or null when there is none (WHA-27). */
  getPatchTuesdayReport(month: string): Promise<PatchTuesdayReport | null>;
  getPatchTuesdayIndex(): Promise<PatchTuesdayIndexRow[]>;
  /** The actors MITRE ATT&CK links to a ransomware family, and the KEV entries used in ransomware (WHA-20). */
  getRansomwareHub(): Promise<RansomwareHub>;
  /** One page of the threat actor directory, most recently updated first. */
  getActorsPage(page: number, pageSize: number): Promise<ActorsHubData>;
  /** The newest CVEs and the total count. */
  getLatestCves(limit: number): Promise<CveHubData>;
  /** Blog posts, newest first. */
  listPosts(): Promise<BlogListItem[]>;
  /** The news sources everyone's feed draws on. */
  getSources(): Promise<{ name: string; url: string }[]>;
  getPost(slug: string): Promise<{
    title: string;
    coverUrl?: string | null;
    body?: BlogPostBodyData['body'];
    categories?: BlogPostBodyData['categories'];
    seoTitle?: string | null;
    seoDescription?: string | null;
    excerpt?: string | null;
    imageUrl?: string | null;
    publishedAt?: string | null;
    updatedAt?: string | null;
    authorName?: string | null;
  } | null>;
}

/** Same page size as the app's KEV hub (client/src/pages/exploited-vulnerabilities.tsx). */
const KEV_PAGE_SIZE = 50;
/** Same page size as the app's directory (client/src/pages/threat-actors.tsx). */
const ACTORS_PAGE_SIZE = 20;
/** Articles written into /threatfeed (the app's first page shows 10; the extra ones add links). */
const FEED_SIZE = 20;
/** The newest CVEs written into /cve. The app pages through the rest client-side. */
const CVE_HUB_SIZE = 50;
const CVE_ID = /^CVE-\d{4}-\d{4,}$/;
// Listing pages that get a CollectionPage and breadcrumb.
const HUB_NAMES: Record<string, string> = {
  '/glossary': 'Glossary',
  '/guides': 'Guides',
  '/cve': 'Latest CVEs',
  '/cisa-kev': 'CISA KEV catalog',
  '/threat-actors': 'Threat actors',
  '/vendors': 'Vendors',
  '/cwe': 'Weaknesses (CWE)',
  '/ransomware-groups': 'Ransomware groups',
  // Breadcrumbs only (WHA-108): these pages had no structured data.
  '/blog': 'Blog',
  '/threatfeed': 'Threat feed',
  '/feeds': 'RSS and JSON feeds',
};

/** Pages that are one document, not a list, so they are typed WebPage. */
const SINGLE_PAGES = new Set(['/feeds']);

const redirectTo = (path: string): PageHead => ({
  status: 301,
  redirect: path,
  title: DEFAULT_TITLE,
  description: DEFAULT_DESCRIPTION,
});

/** Breadcrumbs for the developer docs (WHA-108): Home > API docs > page. */
const docsJsonLd = (pathname: string, title: string, description: string, name: string) =>
  hubJsonLd({
    path: pathname,
    name,
    title,
    description,
    pageType: 'WebPage',
    parent: pathname === DOCS_ROOT ? undefined : { name: 'API docs', path: DOCS_ROOT },
  });

const notFound = (title: string, description: string): PageHead => ({
  status: 404,
  title,
  description,
  noindex: true,
});

/** The page's own social preview image and its alt text (WHA-111), or nothing when it uses the shared image. */
const ownImage = (pathname: string) => {
  const image = ogImageForPath(pathname);
  return image ? { image, imageAlt: ogCardForPath(pathname)!.alt } : {};
};

export async function resolvePageHead(rawPathname: string, data: PageData, search = ''): Promise<PageHead> {
  const pathname = rawPathname.split(/[?#]/)[0].replace(/\/+$/, '') || '/';
  const segments = pathname.split('/').filter(Boolean);
  const [section, id] = segments;

  // Developer docs (WHA-71): guides from docs/api/*.md and the API reference.
  if (section === 'docs') {
    if (pathname === REFERENCE_PATH) {
      return { status: 200, ...REFERENCE_META, canonical: canonicalFor(pathname), jsonLd: docsJsonLd(pathname, REFERENCE_META.title, REFERENCE_META.description, 'API reference'), body: renderReferenceBody() };
    }
    const page = findDocPage(pathname);
    if (!page) return notFound('Page Not Found | WhatCyber API docs', 'This page of the developer docs could not be found.');
    return { status: 200, title: docTitle(page), description: page.description, canonical: canonicalFor(pathname), jsonLd: docsJsonLd(pathname, docTitle(page), page.description, page.slug === 'index' ? 'API docs' : page.title), body: renderDocBody(page) };
  }

  // Fixed pages with their own title and description.
  const fixed = STATIC_PAGE_META[pathname];
  if (pathname === '/' && fixed) {
    return {
      status: 200,
      title: fixed.title,
      description: fixed.description,
      canonical: canonicalFor('/'),
      jsonLd: landingJsonLd(),
      body: renderLandingBody(),
    };
  }
  if (fixed && segments.length <= 1) {
    const hubName = HUB_NAMES[pathname];
    let body: string | undefined;
    // The paged lists: page N gets its own title, and a page past the last one does not exist.
    const requested = parseInt(new URLSearchParams(search).get('page') ?? '1', 10);
    const listPage = Number.isFinite(requested) && requested > 1 ? requested : 1;
    const pastTheEnd = () => notFound(NOT_FOUND_META.title, NOT_FOUND_META.description);
    let meta = fixed;
    if (pathname === '/cisa-kev') {
      const kev = await data.getKevPage(listPage, KEV_PAGE_SIZE);
      if (listPage > kev.totalPages) return pastTheEnd();
      meta = pagedMeta(fixed, listPage);
      body = renderKevHubBody(kev);
    } else if (pathname === '/threat-actors') {
      const actors = await data.getActorsPage(listPage, ACTORS_PAGE_SIZE);
      if (listPage > actors.totalPages) return pastTheEnd();
      meta = pagedMeta(fixed, listPage);
      body = renderActorsHubBody(actors);
    } else if (pathname === '/glossary') {
      body = renderGlossaryIndexBody();
    } else if (pathname === GUIDES_PATH) {
      body = renderGuidesIndexBody();
    } else if (pathname === '/feeds') {
      body = renderFeedsBody();
    } else if (pathname === '/about') {
      body = renderAboutBody();
    } else if (pathname === '/contact') {
      body = renderContactBody();
    } else if (pathname === '/privacy') {
      body = renderPrivacyBody();
    } else if (pathname === '/terms') {
      body = renderTermsBody();
    } else if (pathname === '/sources') {
      body = renderSourcesBody(await data.getSources());
    } else if (pathname === '/blog') {
      // The page's tags do not come from the CMS, so they are kept when it cannot be reached.
      const posts = await data.listPosts().catch(() => null);
      if (posts) body = renderBlogIndexBody(posts);
    } else if (pathname === '/ransomware-groups') {
      body = renderRansomwareHubBody(await data.getRansomwareHub());
    } else if (pathname === '/cve') {
      body = renderCveHubBody(await data.getLatestCves(CVE_HUB_SIZE));
    } else if (pathname === '/threatfeed') {
      // Filtered and personal views (?source, ?search, ?view) differ from the default list, so they get no copy.
      const params = new URLSearchParams(search);
      if (!params.has('source') && !params.has('search') && !params.has('view')) {
        body = renderFeedBody(await data.getLatestArticles(FEED_SIZE));
      }
    } else if (pathname === '/vendors') {
      body = renderVendorsIndexBody(await data.getVendorIndex());
    } else if (pathname === '/cwe') {
      body = renderCweIndexBody(await data.getCweIndex());
    }
    return {
      status: 200,
      title: meta.title,
      description: meta.description,
      // The feed pages in the app, not by URL, so ?page=N is never a separate page.
      canonical: canonicalFor(pathname, pathname === '/threatfeed' ? '' : search),
      noindex: isNoindexPath(pathname),
      body,
      jsonLd: pathname === '/about'
        ? aboutJsonLd({ title: meta.title, description: meta.description, authorName: GUIDE_AUTHOR.name, authorJobTitle: GUIDE_AUTHOR.jobTitle, authorBio: GUIDE_AUTHOR.bio, authorPath: authorPath(GUIDE_AUTHOR.slug), authorSameAs: GUIDE_AUTHOR.sameAs })
        : hubName
        ? hubJsonLd({
            path: pathname,
            name: hubName,
            title: meta.title,
            description: meta.description,
            pageType: SINGLE_PAGES.has(pathname) ? 'WebPage' : undefined,
            // The FAQ is on the first page of the KEV catalog only.
            faq: pathname === '/cisa-kev' && listPage === 1 ? KEV_FAQ : pathname === '/ransomware-groups' ? RANSOMWARE_FAQ : undefined,
          })
        : undefined,
    };
  }

  // The dashboard has no page-specific text of its own yet.
  if (pathname === '/dashboard') {
    return {
      status: 200,
      title: DEFAULT_TITLE,
      description: DEFAULT_DESCRIPTION,
      canonical: canonicalFor(pathname),
    };
  }

  // Other fixed pages (login, settings, ...) and /article/*: generic text, kept out of the index.
  if (isNoindexPath(pathname)) {
    return {
      status: 200,
      title: DEFAULT_TITLE,
      description: DEFAULT_DESCRIPTION,
      noindex: true,
    };
  }

  // Glossary terms (WHA-25): /glossary/:slug. The index is a fixed page above.
  if (section === 'glossary' && segments.length === 2) {
    const term = findTerm(id);
    if (!term) return notFound('Term Not Found | WhatCyber', 'This glossary term could not be found.');
    const meta = termMeta(term);
    return {
      status: 200,
      title: meta.title,
      description: meta.description,
      canonical: canonicalFor(pathname),
      jsonLd: glossaryTermJsonLd({ path: termPath(term.slug), term: termHeading(term), description: meta.description, definition: term.definition, setPath: GLOSSARY_PATH }),
      body: renderGlossaryTermBody(term),
    };
  }

  // Author pages (WHA-27): /authors/:slug.
  if (section === 'authors' && segments.length === 2) {
    const author = findAuthor(id);
    if (!author) return notFound('Author Not Found | WhatCyber', 'This author could not be found.');
    const meta = authorMeta();
    return {
      status: 200,
      title: meta.title,
      description: meta.description,
      canonical: canonicalFor(pathname),
      jsonLd: authorJsonLd({ path: authorPath(author.slug), title: meta.title, description: meta.description, authorName: author.name, authorJobTitle: author.jobTitle, authorBio: author.bio, authorSameAs: author.sameAs }),
      body: renderAuthorBody(),
    };
  }

  // Guides (WHA-26): /guides/:slug. The index is a fixed page above.
  if (section === 'guides' && segments.length === 2) {
    const guide = findGuide(id);
    if (!guide) return notFound('Guide Not Found | WhatCyber', 'This guide could not be found.');
    const meta = guideMeta(guide);
    return {
      status: 200,
      title: meta.title,
      description: meta.description,
      canonical: canonicalFor(pathname),
      ...ownImage(pathname),
      jsonLd: guideJsonLd({ path: guidePath(guide.slug), title: guide.title, description: guide.description, published: guide.published, modified: guide.updated, authorName: GUIDE_AUTHOR.name, authorJobTitle: GUIDE_AUTHOR.jobTitle, authorBio: GUIDE_AUTHOR.bio, authorPath: authorPath(GUIDE_AUTHOR.slug), authorSameAs: GUIDE_AUTHOR.sameAs }),
      body: renderGuideBody(guide),
    };
  }

  // Monthly CISA KEV reports (WHA-30): /reports/kev and /reports/kev/YYYY-MM.
  if (section === 'reports' && (segments.length === 2 || segments.length === 3)) {
    if (id === 'patch-tuesday') {
      if (segments.length === 2) {
        const meta = STATIC_PAGE_META[PATCH_TUESDAY_PATH];
        return {
          status: 200,
          title: meta.title,
          description: meta.description,
          canonical: canonicalFor(pathname),
          ...ownImage(pathname),
          jsonLd: hubJsonLd({ path: pathname, name: 'Patch Tuesday reports', title: meta.title, description: meta.description }),
          body: renderPatchTuesdayIndexBody(await data.getPatchTuesdayIndex()),
        };
      }
      const month = segments[2];
      const report = isPatchMonth(month) ? await data.getPatchTuesdayReport(month) : null;
      if (!report) return notFound('Report Not Found | WhatCyber', 'This report could not be found.');
      const meta = patchTuesdayMeta(report);
      return {
        status: 200,
        title: meta.title,
        description: meta.description,
        canonical: canonicalFor(pathname),
        ...ownImage(pathname),
        jsonLd: kevReportJsonLd({
          path: patchTuesdayReportPath(month),
          title: `Patch Tuesday report: ${report.label}`,
          description: meta.description,
          published: report.releaseDate,
          modified: report.generatedAt,
          crumbs: [
            { name: 'Patch Tuesday reports', path: PATCH_TUESDAY_PATH },
            { name: report.label, path: patchTuesdayReportPath(month) },
          ],
        }),
        body: renderPatchTuesdayBody(report),
      };
    }
    if (id !== 'kev') return notFound('Report Not Found | WhatCyber', 'This report could not be found.');
    if (segments.length === 2) {
      const meta = STATIC_PAGE_META[KEV_REPORT_PATH];
      return {
        status: 200,
        title: meta.title,
        description: meta.description,
        canonical: canonicalFor(pathname),
        ...ownImage(pathname),
        jsonLd: hubJsonLd({ path: pathname, name: 'KEV reports', title: meta.title, description: meta.description }),
        body: renderKevReportIndexBody(await data.getKevReportIndex()),
      };
    }
    const month = segments[2];
    const report = isMonthSlug(month) ? await data.getKevReport(month) : null;
    if (!report) return notFound('Report Not Found | WhatCyber', 'This report could not be found.');
    const meta = reportMeta(report);
    return {
      status: 200,
      title: meta.title,
      description: meta.description,
      canonical: canonicalFor(pathname),
      ...ownImage(pathname),
      jsonLd: kevReportJsonLd({
        path: reportPath(month),
        title: `CISA KEV report: ${report.label}`,
        description: meta.description,
        published: monthRange(month).end,
        modified: report.updatedAt,
        crumbs: [
          { name: 'KEV reports', path: KEV_REPORT_PATH },
          { name: monthLabel(month), path: reportPath(month) },
        ],
      }),
      body: renderKevReportBody(report),
    };
  }

  // The CVSS calculator (WHA-29): an overview and one page per version. ?vector=... only fills the
  // form, so each canonical stays the plain page.
  if (section === 'tools' && (segments.length === 2 || segments.length === 3)) {
    // The CVSS 4.0 calculator was briefly its own page; it is now the 4.0 address of the one calculator.
    if (pathname === CVSS4_LEGACY_PATH) return redirectTo(cvssPath('4-0'));
    if (pathname === EXPOSURE_TOOL_PATH) {
      // The vendors with the most KEV entries link to their hubs; the page still works if the list is unavailable.
      const vendors = await data.getVendorIndex().catch(() => []);
      return {
        status: 200,
        title: EXPOSURE_META.title,
        description: EXPOSURE_META.description,
        canonical: canonicalFor(pathname),
        jsonLd: hubJsonLd({ path: pathname, name: 'KEV exposure checker', title: EXPOSURE_META.title, description: EXPOSURE_META.description, faq: EXPOSURE_FAQ }),
        body: renderExposureToolBody(vendors),
      };
    }
    if (pathname === PRIORITISE_TOOL_PATH) {
      return {
        status: 200,
        title: PRIORITISE_META.title,
        description: PRIORITISE_META.description,
        canonical: canonicalFor(pathname),
        jsonLd: hubJsonLd({ path: pathname, name: 'CVE prioritiser', title: PRIORITISE_META.title, description: PRIORITISE_META.description, faq: PRIORITISE_FAQ }),
        body: renderPrioritiseToolBody(),
      };
    }
    const view: CvssView | null =
      pathname === CVSS_TOOL_PATH ? 'overview' : segments.length === 3 && id === 'cvss-calculator' && isCvssVersionSlug(segments[2]) ? segments[2] : null;
    if (!view) return notFound('Tool Not Found | WhatCyber', 'This tool could not be found.');
    const meta = STATIC_PAGE_META[cvssPath(view)];
    return {
      status: 200,
      title: meta.title,
      description: meta.description,
      canonical: canonicalFor(pathname),
      jsonLd: hubJsonLd({
        path: pathname,
        name: CVSS_VIEW_TEXT[view].h1,
        title: meta.title,
        description: meta.description,
        faq: faqFor(view),
        parent: view === 'overview' ? undefined : { name: 'CVSS calculator', path: CVSS_TOOL_PATH },
      }),
      body: renderCvssToolBody(view),
    };
  }

  // Product pages: /vendors/<vendor>/<product>. Only products with enough KEV entries have a page.
  if (segments.length === 3 && section === 'vendors') {
    const productSlug = segments[2];
    if (id !== id.toLowerCase() || productSlug !== productSlug.toLowerCase()) {
      return redirectTo(productUrl(id.toLowerCase(), productSlug.toLowerCase()));
    }
    const hub = await data.getProductHub(id, productSlug);
    if (!hub) return notFound('Product Not Found | WhatCyber', 'This product page could not be found.');
    const seo = productSeo(hub);
    const parent = hub.vendorHub ? { name: hub.vendorHub.name, path: vendorUrl(hub.vendorHub.slug) } : { name: 'Vendors', path: VENDORS_HUB };
    return {
      status: 200,
      title: seo.title,
      description: seo.description,
      canonical: canonicalFor(pathname),
      jsonLd: hubJsonLd({
        path: productUrl(hub.vendorSlug, hub.productSlug),
        name: hub.productName,
        title: seo.title,
        description: seo.description,
        parent,
      }),
      body: renderProductHubBody(hub),
    };
  }

  // Vendor hubs: /vendors/<slug>. Only the top vendors have a page; anything else is a 404.
  if (segments.length === 2 && section === 'vendors') {
    if (id !== id.toLowerCase()) return redirectTo(vendorUrl(id.toLowerCase()));
    const hub = await data.getVendorHub(id);
    if (!hub) return notFound('Vendor Not Found | WhatCyber', 'This vendor page could not be found.');
    const seo = vendorSeo(hub);
    return {
      status: 200,
      title: seo.title,
      description: seo.description,
      canonical: canonicalFor(pathname),
      noindex: hub.cveCount < MIN_CVES_FOR_INDEX,
      jsonLd: hubJsonLd({
        path: vendorUrl(hub.slug),
        name: hub.name,
        title: seo.title,
        description: seo.description,
        parent: { name: 'Vendors', path: VENDORS_HUB },
      }),
      body: renderVendorHubBody(hub),
    };
  }

  // CWE hubs: /cwe/CWE-79. Only the top weaknesses have a page.
  if (segments.length === 2 && section === 'cwe') {
    if (!CWE_ID_PATTERN.test(id)) return notFound('Weakness Not Found | WhatCyber', 'This weakness page could not be found.');
    if (id !== id.toUpperCase()) return redirectTo(cweUrl(id));
    const hub = await data.getCweHub(id);
    if (!hub) return notFound('Weakness Not Found | WhatCyber', 'This weakness page could not be found.');
    const seo = cweSeo(hub);
    return {
      status: 200,
      title: seo.title,
      description: seo.description,
      canonical: canonicalFor(pathname),
      noindex: hub.cveCount < MIN_CVES_FOR_INDEX,
      jsonLd: hubJsonLd({
        path: cweUrl(hub.id),
        name: hub.id,
        title: seo.title,
        description: seo.description,
        parent: { name: 'Weaknesses', path: CWE_HUB },
      }),
      body: renderCweHubBody(hub),
    };
  }

  if (segments.length === 2 && section === 'cve') {
    if (!/^CVE-\d{4}-\d{4,}$/i.test(id)) return notFound('Vulnerability Not Found | WhatCyber', 'This vulnerability could not be found.');
    // One address per CVE: the id is upper case.
    if (!CVE_ID.test(id)) return redirectTo(cveUrl(id.toUpperCase()));

    const record = await data.getCve(id);
    if (!record) return notFound('Vulnerability Not Found | WhatCyber', 'This vulnerability could not be found.');
    const { kev, nvd } = record;

    // Same inputs as client/src/pages/cve-detail.tsx: KEV text when it is in the KEV catalog.
    const vendors = nvd?.vendors ?? [];
    const description = kev ? kev.shortDescription : nvd?.description ?? '';

    const seo = cveSeo({
      cveID: id,
      vendor: kev ? kev.vendorProject : vendors.length > 0 ? vendors.join(', ') : 'Unknown Vendor',
      product: kev ? kev.product : '',
      vulnerabilityName: kev?.vulnerabilityName,
      isKev: Boolean(kev),
      description,
    });

    // WHA-23: a CVE outside the KEV catalog with no description or no references is thin. It stays out
    // of the index until it has them. When the stored text could not be read right now, it is not judged.
    const thin = !kev && Boolean(nvd) && nvd?.contentKnown !== false && (!nvd?.description || (nvd?.references ?? []).length === 0);

    return {
      status: 200,
      ...seo,
      noindex: thin || undefined,
      canonical: `${SITE_URL}${cveUrl(id)}`,
      body: renderCveBody(record),
      jsonLd: cveJsonLd({
        id,
        title: seo.title,
        description: seo.description,
        isKev: Boolean(kev),
        published: nvd?.publishedDate ?? kev?.dateAdded,
        modified: nvd?.lastModifiedDate ?? kev?.dateAdded,
      }),
    };
  }

  if (segments.length === 2 && section === 'threat-actors') {
    const actor = await data.getActor(UUID_PATTERN.test(id) ? id : id.toLowerCase());
    if (!actor) return notFound('Threat Actor Not Found | WhatCyber', 'This threat actor profile could not be loaded.');

    // The old id-based address, or a slug in the wrong case, moves to the readable one.
    if (actor.slug && id !== actor.slug) return redirectTo(actorUrl(actor));

    // The written profile (WHA-20) leads when there is a reviewed one; drafts show on previews only.
    const profile = publishedProfile(actor.slug, showDrafts(process.env.VERCEL_ENV));
    const facts: ActorFacts = {
      name: actor.name,
      attackId: actor.attackId ?? null,
      aliases: actor.aliases ?? [],
      techniques: actor.techniques ?? [],
      software: actor.software ?? [],
      cves: actor.cves ?? [],
    };
    const seo = actorSeo({ name: actor.name, aliases: actor.aliases, description: profileDescription(profile, facts, actor.description) });
    return {
      status: 200,
      ...seo,
      canonical: canonicalFor(pathname),
      body: renderActorBody({ ...actor, profile }),
      jsonLd: actorJsonLd({
        slug: actor.slug || actor.id,
        name: actor.name,
        title: seo.title,
        description: seo.description,
        aliases: actor.aliases,
      }),
    };
  }

  if (segments.length === 2 && section === 'blog') {
    const post = await data.getPost(id);
    if (!post) return notFound('Post not found | WhatCyber', 'This blog post could not be found.');

    return {
      status: 200,
      title: post.seoTitle || post.title,
      description: post.seoDescription || post.excerpt || STATIC_PAGE_META['/blog'].description,
      canonical: canonicalFor(pathname),
      type: 'article',
      image: post.imageUrl || undefined,
      body: renderBlogPostBody(post),
      jsonLd: blogPostJsonLd({
        slug: id,
        title: post.seoTitle || post.title,
        description: post.seoDescription || post.excerpt || undefined,
        image: post.imageUrl,
        published: post.publishedAt,
        modified: post.updatedAt,
        authorName: post.authorName,
      }),
    };
  }

  // Not a page of the app (the route list in vercel.json should not send these here).
  return notFound(NOT_FOUND_META.title, NOT_FOUND_META.description);
}
