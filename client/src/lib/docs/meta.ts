import { DOC_PAGES, type DocPage } from './content.js';

// Titles and paths for the developer docs (WHA-71), shared by the app, the server-written head
// tags (server/services/page-head.ts) and the sitemap, so all three agree. Titles must not call
// the API free (WHA-12).

export const DOCS_ROOT = '/docs';
export const REFERENCE_PATH = '/docs/reference';

export const docTitle = (page: DocPage) =>
  page.slug === 'index' ? 'WhatCyber API: CVE, KEV, EPSS and threat actor data' : `${page.title} | WhatCyber API docs`;

export const REFERENCE_META = {
  title: 'API reference: endpoints, parameters and fields | WhatCyber API docs',
  description:
    'Every WhatCyber API endpoint for CVEs, CISA KEV, vendors, threat actors, news and change sync, with parameters, response fields, errors and real examples.',
};

export function findDocPage(pathname: string): DocPage | undefined {
  const path = pathname.replace(/\/+$/, '') || '/';
  return DOC_PAGES.find((page) => page.path === path);
}

/** Every indexable docs URL, guides first. */
export const DOCS_PATHS = [...DOC_PAGES.map((page) => page.path), REFERENCE_PATH];
