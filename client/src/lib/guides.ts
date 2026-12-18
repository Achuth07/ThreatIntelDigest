/**
 * The guides (WHA-26): /guides and /guides/:slug. Long-form pages written as Markdown, parsed by the
 * same small parser as the developer docs (lib/docs/markdown.ts) so the app and the server-rendered
 * copy show the same text. Keep this file free of React and browser APIs, the server uses it too.
 */
import { FEEDS_GUIDE } from './guides/feeds-guide.js';
import { PRIORITISE_GUIDE } from './guides/prioritise-guide.js';

export const GUIDES_PATH = '/guides';
export const guidePath = (slug: string) => `${GUIDES_PATH}/${slug}`;

export const GUIDES_INTRO =
  'Practical guides on choosing threat intelligence sources and deciding which vulnerabilities to fix first, written by a security engineer and linked to live WhatCyber data.';

/** The person named on each guide. The bio is exactly what the author supplied. */
export const GUIDE_AUTHOR = {
  slug: 'achuth-chandra',
  name: 'Achuth Chandra',
  jobTitle: 'Security Engineer',
  bio: 'Achuth Chandra is a security engineer who works on vulnerability management, security engineering and automation at a large technology company. Achuth also builds WhatCyber, the threat intelligence site you are reading.',
  /** Public professional profiles (Person sameAs, linked on /about and the author page). Add only URLs Achuth confirms. */
  sameAs: [] as string[],
};

const PROFILE_SITES: Record<string, string> = { 'linkedin.com': 'LinkedIn', 'github.com': 'GitHub', 'x.com': 'X', 'twitter.com': 'X' };
/** Link text for a profile URL, e.g. "LinkedIn" for https://www.linkedin.com/in/... */
export const profileLabel = (url: string): string => {
  const host = new URL(url).hostname.replace(/^www\./, '');
  return PROFILE_SITES[host] ?? host;
};

export const AUTHORS_PATH = '/authors';
export const authorPath = (slug: string) => `${AUTHORS_PATH}/${slug}`;
export const findAuthor = (slug: string) => (slug === GUIDE_AUTHOR.slug ? GUIDE_AUTHOR : null);
export const authorMeta = () => ({
  title: `${GUIDE_AUTHOR.name}, ${GUIDE_AUTHOR.jobTitle}: Author at WhatCyber`,
  description: `${GUIDE_AUTHOR.bio} Read the guides ${GUIDE_AUTHOR.name} has written on threat intelligence feeds and patch prioritisation.`.slice(0, 300),
});

export interface Guide {
  slug: string;
  title: string;
  /** Short name for links and lists. */
  nav: string;
  description: string;
  published: string;
  updated: string;
  markdown: string;
}

export const GUIDES: Guide[] = [
  {
    slug: 'free-threat-intelligence-feeds',
    title: 'Free threat intelligence feeds: 11 sources compared',
    nav: 'Free threat intelligence feeds',
    description:
      'Eleven free threat intelligence feeds compared: what each provides, the formats, whether you need an account, and the licence limits to check before commercial use.',
    published: '2026-12-16',
    updated: '2026-12-16',
    markdown: FEEDS_GUIDE,
  },
  {
    slug: 'prioritise-patching-kev-epss-cvss',
    title: 'How to prioritise vulnerability patching with KEV, EPSS and CVSS',
    nav: 'Prioritise patching with KEV, EPSS and CVSS',
    description:
      'Patch CISA KEV entries first, then rank the rest by EPSS and CVSS and adjust for exposure. A four-tier order with worked examples and the mistakes to avoid.',
    published: '2026-12-16',
    updated: '2026-12-16',
    markdown: PRIORITISE_GUIDE,
  },
];

export const findGuide = (slug: string) => GUIDES.find((g) => g.slug === slug) ?? null;

export const guideMeta = (g: Guide) => ({ title: `${g.title} | WhatCyber`, description: g.description });

export const formatDay = (iso: string) =>
  new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
