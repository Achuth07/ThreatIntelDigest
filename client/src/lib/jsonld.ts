/**
 * Structured data (JSON-LD) for the public pages, in one place.
 *
 * The server writes these into the HTML (api/page.ts and the build) so crawlers that do not run
 * JavaScript see them; the landing page and blog post also pass theirs to the SEO component.
 * Keep this file free of React and browser APIs, the server imports it too.
 */

import { SITE_URL } from './seo-core.js';

type Json = Record<string, any>;

const CONTEXT = 'https://schema.org';

export const WEBSITE_ID = `${SITE_URL}/#website`;
export const ORGANIZATION_ID = `${SITE_URL}/#organization`;

export const websiteNode = (): Json => ({
  '@type': 'WebSite',
  '@id': WEBSITE_ID,
  name: 'WhatCyber',
  url: `${SITE_URL}/`,
  publisher: { '@id': ORGANIZATION_ID },
});

export const organizationNode = (): Json => ({
  '@type': 'Organization',
  '@id': ORGANIZATION_ID,
  name: 'WhatCyber',
  url: SITE_URL,
  logo: `${SITE_URL}/android-chrome-512x512.png`,
  sameAs: ['https://x.com/WhatCyber_', 'https://www.linkedin.com/company/whatcyber/'],
});

// The site and its publisher, defined in every page's graph so references by @id resolve.
const siteNodes = (): Json[] => [websiteNode(), organizationNode()];

/** Home > hub > page. Items are { name, path } with paths on the www host. */
export const breadcrumbNode = (pageUrl: string, items: { name: string; path: string }[]): Json => ({
  '@type': 'BreadcrumbList',
  '@id': `${pageUrl}#breadcrumb`,
  itemListElement: items.map((item, index) => ({
    '@type': 'ListItem',
    position: index + 1,
    name: item.name,
    item: `${SITE_URL}${item.path}`,
  })),
});

const iso = (value: unknown): string | undefined => {
  if (!value) return undefined;
  const date = new Date(value as any);
  return Number.isNaN(date.getTime()) ? undefined : date.toISOString();
};

const compact = (value: Json): Json => {
  Object.keys(value).forEach((key) => value[key] === undefined && delete value[key]);
  return value;
};

const webPageNode = (pageUrl: string, fields: Json): Json =>
  compact({
    '@type': 'WebPage',
    '@id': `${pageUrl}#webpage`,
    url: pageUrl,
    inLanguage: 'en',
    isPartOf: { '@id': WEBSITE_ID },
    breadcrumb: { '@id': `${pageUrl}#breadcrumb` },
    ...fields,
  });

/** CVE detail page: the page itself plus its breadcrumb. */
export function cveJsonLd(input: {
  id: string;
  title: string;
  description: string;
  isKev: boolean;
  published?: unknown;
  modified?: unknown;
}): Json {
  const pageUrl = `${SITE_URL}/cve/${input.id}`;
  return {
    '@context': CONTEXT,
    '@graph': [
      ...siteNodes(),
      webPageNode(pageUrl, {
        name: input.title,
        description: input.description,
        datePublished: iso(input.published),
        dateModified: iso(input.modified),
      }),
      breadcrumbNode(pageUrl, [
        { name: 'Home', path: '/' },
        { name: input.isKev ? 'CISA KEV catalog' : 'Vulnerabilities', path: input.isKev ? '/cisa-kev' : '/cve' },
        { name: input.id, path: `/cve/${input.id}` },
      ]),
    ],
  };
}

/** Threat actor profile: the page, the group it is about, and its breadcrumb. */
export function actorJsonLd(input: {
  slug: string;
  name: string;
  title: string;
  description: string;
  aliases?: string[] | null;
}): Json {
  const pageUrl = `${SITE_URL}/threat-actors/${input.slug}`;
  const aliases = (input.aliases ?? []).filter(Boolean);
  return {
    '@context': CONTEXT,
    '@graph': [
      ...siteNodes(),
      webPageNode(pageUrl, {
        name: input.title,
        description: input.description,
        about: compact({
          '@type': 'Thing',
          name: input.name,
          alternateName: aliases.length ? aliases : undefined,
        }),
      }),
      breadcrumbNode(pageUrl, [
        { name: 'Home', path: '/' },
        { name: 'Threat actors', path: '/threat-actors' },
        { name: input.name, path: `/threat-actors/${input.slug}` },
      ]),
    ],
  };
}

/** A listing page: /cve, /cisa-kev, /threat-actors. */
export function hubJsonLd(input: {
  path: string;
  name: string;
  title: string;
  description: string;
  /** Questions shown on the page, written out as FAQPage data. */
  faq?: { question: string; answer: string }[];
  /** The hub this page sits under, shown as the middle breadcrumb (e.g. Vendors > Fortinet). */
  parent?: { name: string; path: string };
  /** CollectionPage for lists (the default); WebPage for a single page such as a docs guide. */
  pageType?: 'CollectionPage' | 'WebPage';
}): Json {
  const pageUrl = `${SITE_URL}${input.path}`;
  return {
    '@context': CONTEXT,
    '@graph': [
      ...siteNodes(),
      webPageNode(pageUrl, { '@type': input.pageType ?? 'CollectionPage', name: input.title, description: input.description }),
      breadcrumbNode(pageUrl, [
        { name: 'Home', path: '/' },
        ...(input.parent ? [input.parent] : []),
        { name: input.name, path: input.path },
      ]),
      ...(input.faq?.length
        ? [
            {
              '@type': 'FAQPage',
              mainEntity: input.faq.map(({ question, answer }) => ({
                '@type': 'Question',
                name: question,
                acceptedAnswer: { '@type': 'Answer', text: answer },
              })),
            },
          ]
        : []),
    ],
  };
}

/** A glossary term (WHA-25): the page, the term it defines and its breadcrumb. */
export function glossaryTermJsonLd(input: { path: string; term: string; description: string; definition: string; setPath: string }): Json {
  const pageUrl = `${SITE_URL}${input.path}`;
  return {
    '@context': CONTEXT,
    '@graph': [
      ...siteNodes(),
      webPageNode(pageUrl, { '@type': 'WebPage', name: input.term, description: input.description }),
      {
        '@type': 'DefinedTerm',
        '@id': `${pageUrl}#term`,
        name: input.term,
        description: input.definition,
        url: pageUrl,
        inDefinedTermSet: `${SITE_URL}${input.setPath}`,
      },
      breadcrumbNode(pageUrl, [
        { name: 'Home', path: '/' },
        { name: 'Glossary', path: input.setPath },
        { name: input.term, path: input.path },
      ]),
    ],
  };
}

/** A guide (WHA-26): an article with a named author, plus its breadcrumb. */
export function guideJsonLd(input: { path: string; title: string; description: string; published: string; modified: string; authorName: string; authorJobTitle: string; authorBio: string; authorPath: string; authorSameAs?: string[] }): Json {
  const pageUrl = `${SITE_URL}${input.path}`;
  return {
    '@context': CONTEXT,
    '@graph': [
      ...siteNodes(),
      compact({
        '@type': 'Article',
        '@id': `${pageUrl}#article`,
        mainEntityOfPage: { '@type': 'WebPage', '@id': pageUrl },
        headline: input.title,
        description: input.description,
        datePublished: iso(input.published),
        dateModified: iso(input.modified),
        author: { '@id': `${SITE_URL}${input.authorPath}#person` },
        publisher: { '@id': ORGANIZATION_ID },
      }),
      personNode(input),
      breadcrumbNode(pageUrl, [{ name: 'Home', path: '/' }, { name: 'Guides', path: '/guides' }, { name: input.title, path: input.path }]),
    ],
  };
}

const personNode = (input: { authorName: string; authorJobTitle: string; authorBio: string; authorPath: string; authorSameAs?: string[] }): Json =>
  compact({
    '@type': 'Person',
    '@id': `${SITE_URL}${input.authorPath}#person`,
    name: input.authorName,
    jobTitle: input.authorJobTitle,
    description: input.authorBio,
    url: `${SITE_URL}${input.authorPath}`,
    worksFor: { '@id': ORGANIZATION_ID },
    sameAs: input.authorSameAs?.length ? input.authorSameAs : undefined,
  });

/** The About page (WHA-105): an AboutPage about the organization, naming its founder. */
export function aboutJsonLd(input: { title: string; description: string; authorName: string; authorJobTitle: string; authorBio: string; authorPath: string; authorSameAs?: string[] }): Json {
  const pageUrl = `${SITE_URL}/about`;
  const personId = `${SITE_URL}${input.authorPath}#person`;
  return {
    '@context': CONTEXT,
    '@graph': [
      websiteNode(),
      { ...organizationNode(), founder: { '@id': personId } },
      webPageNode(pageUrl, { '@type': 'AboutPage', name: input.title, description: input.description, about: { '@id': ORGANIZATION_ID }, mainEntity: { '@id': ORGANIZATION_ID } }),
      personNode(input),
      breadcrumbNode(pageUrl, [{ name: 'Home', path: '/' }, { name: 'About', path: '/about' }]),
    ],
  };
}

/** An author page (WHA-27): a profile page for the person named on the guides. */
export function authorJsonLd(input: { path: string; title: string; description: string; authorName: string; authorJobTitle: string; authorBio: string; authorSameAs?: string[] }): Json {
  const pageUrl = `${SITE_URL}${input.path}`;
  return {
    '@context': CONTEXT,
    '@graph': [
      ...siteNodes(),
      webPageNode(pageUrl, { '@type': 'ProfilePage', name: input.title, description: input.description, mainEntity: { '@id': `${pageUrl}#person` } }),
      personNode({ ...input, authorPath: input.path }),
      breadcrumbNode(pageUrl, [{ name: 'Home', path: '/' }, { name: input.authorName, path: input.path }]),
    ],
  };
}

/** A monthly KEV report (WHA-30): an article about one month of CISA KEV data. */
export function kevReportJsonLd(input: { path: string; title: string; description: string; published: string; modified?: string | null; crumbs: { name: string; path: string }[] }): Json {
  const pageUrl = `${SITE_URL}${input.path}`;
  return {
    '@context': CONTEXT,
    '@graph': [
      ...siteNodes(),
      compact({
        '@type': 'Article',
        '@id': `${pageUrl}#article`,
        mainEntityOfPage: { '@type': 'WebPage', '@id': pageUrl },
        headline: input.title,
        description: input.description,
        datePublished: iso(input.published),
        dateModified: iso(input.modified ?? input.published),
        author: { '@id': ORGANIZATION_ID },
        publisher: { '@id': ORGANIZATION_ID },
      }),
      breadcrumbNode(pageUrl, [{ name: 'Home', path: '/' }, ...input.crumbs]),
    ],
  };
}

/** Blog post: an article with a named author, plus its breadcrumb. */
export function blogPostJsonLd(input: {
  slug: string;
  title: string;
  description?: string;
  image?: string | null;
  published?: unknown;
  modified?: unknown;
  authorName?: string | null;
}): Json {
  const pageUrl = `${SITE_URL}/blog/${input.slug}`;
  return {
    '@context': CONTEXT,
    '@graph': [
      ...siteNodes(),
      compact({
        '@type': 'BlogPosting',
        '@id': `${pageUrl}#article`,
        mainEntityOfPage: { '@type': 'WebPage', '@id': pageUrl },
        headline: input.title,
        description: input.description,
        image: input.image ? [input.image] : undefined,
        datePublished: iso(input.published),
        dateModified: iso(input.modified ?? input.published),
        author: { '@type': 'Person', name: input.authorName || 'WhatCyber Team' },
        publisher: { '@id': ORGANIZATION_ID },
      }),
      breadcrumbNode(pageUrl, [
        { name: 'Home', path: '/' },
        { name: 'Blog', path: '/blog' },
        { name: input.title, path: `/blog/${input.slug}` },
      ]),
    ],
  };
}

/**
 * The landing page FAQ. Shown on the page, in the server-rendered copy (server/services/page-body.ts)
 * and as FAQPage structured data, so all three say the same thing.
 */
export const LANDING_FAQ: { question: string; answer: string }[] = [
  {
    question: 'What is WhatCyber?',
    answer:
      "WhatCyber is a comprehensive cybersecurity threat intelligence aggregator. It collects and organizes the latest security news, CVE vulnerabilities, and threat reports from trusted sources like Bleeping Computer, Unit 42, and Dark Reading into a single, real-time dashboard.",
  },
  {
    question: 'What are KEVs and why do they matter?',
    answer:
      "KEVs, or Known Exploited Vulnerabilities, are security flaws that are actively being used by attackers in the wild. We integrate the CISA KEV catalog to help you prioritize patching the most dangerous vulnerabilities first.",
  },
  {
    question: 'What information is in the Threat Actor profiles?',
    answer:
      "Our Threat Actor Directory combines MITRE ATT&CK framework data with real-time news. You get detailed insights into an actor's aliases, targeted sectors, methods, and the latest activities associated with them.",
  },
  {
    question: 'Is WhatCyber free to use?',
    answer:
      "Yes, WhatCyber offers a free tier that provides access to essential threat intelligence feeds, vulnerability updates, and threat actor profiles. We believe in democratizing access to cybersecurity information.",
  },
  {
    question: 'How often is the threat feed updated?',
    answer:
      "Our threat feed is updated in real-time. As soon as our sources publish new information, it is automatically aggregated and displayed on your dashboard, ensuring you never miss critical security updates.",
  },
  {
    question: 'Can I customize my news sources?',
    answer:
      "Absolutely. WhatCyber allows you to follow specific RSS feeds and customize your dashboard to focus on the sources and topics that matter most to you and your organization.",
  },
];

/**
 * Landing page: the site, the organisation and the FAQ.
 *
 * No SoftwareApplication node: Google only accepts one with an aggregateRating or review, which
 * WhatCyber does not have, and the incomplete node showed as a markup error (WHA-97).
 */
export function landingJsonLd(): Json {
  return {
    '@context': CONTEXT,
    '@graph': [
      ...siteNodes(),
      {
        '@type': 'FAQPage',
        mainEntity: LANDING_FAQ.map(({ question, answer }) => ({
          '@type': 'Question',
          name: question,
          acceptedAnswer: { '@type': 'Answer', text: answer },
        })),
      },
    ],
  };
}
