/**
 * Social preview images for guides and reports (WHA-111).
 *
 * Each guide and each KEV or Patch Tuesday report gets its own 1200x630 card at /og/<page path>.png,
 * drawn on request by api/og.ts. The text comes from the page path alone (guide title, report month),
 * so no card ever reads the database or R2.
 * Keep this file free of React and browser APIs, the server uses it too.
 */

import { SITE_URL } from './seo-core.js';
import { GUIDES_PATH, findGuide } from './guides.js';
import { KEV_REPORT_PATH, availableMonths as kevMonths, monthLabel as kevMonthLabel } from './kev-report.js';
import { PATCH_TUESDAY_PATH, availableMonths as patchMonths, monthLabel as patchMonthLabel } from './patch-tuesday.js';

export interface OgCard {
  /** Small uppercase label above the title, e.g. "CISA KEV REPORT". */
  kicker: string;
  title: string;
  subtitle: string;
  /** Alt text for the image. */
  alt: string;
}

export const OG_PREFIX = '/og';

const KEV_INDEX_SUBTITLE = 'Every month: what CISA added, which vendors, how fast, and ransomware use.';
const PATCH_INDEX_SUBTITLE = "Microsoft's monthly security updates with KEV status and EPSS for every flaw.";

/** The card for a page path such as /guides/some-guide or /reports/kev/2026-11, or null when the page has none. */
export function ogCardForPath(pathname: string, now: Date = new Date()): OgCard | null {
  const parts = pathname.split('/').filter(Boolean);

  if (parts[0] === GUIDES_PATH.slice(1) && parts.length === 2) {
    const guide = findGuide(parts[1]);
    if (!guide) return null;
    return { kicker: 'GUIDE', title: guide.title, subtitle: guide.description, alt: `Guide: ${guide.title}` };
  }

  if (parts[0] !== 'reports') return null;

  if (parts[1] === KEV_REPORT_PATH.split('/')[2]) {
    if (parts.length === 2) return { kicker: 'CISA KEV REPORTS', title: 'Monthly CISA KEV reports', subtitle: KEV_INDEX_SUBTITLE, alt: 'Monthly CISA KEV reports' };
    if (parts.length === 3 && kevMonths(now).includes(parts[2])) {
      const label = kevMonthLabel(parts[2]);
      return { kicker: 'CISA KEV REPORT', title: label, subtitle: `New known exploited vulnerabilities in ${label}: vendors, timing and ransomware use.`, alt: `CISA KEV report for ${label}` };
    }
    return null;
  }

  if (parts[1] === PATCH_TUESDAY_PATH.split('/')[2]) {
    if (parts.length === 2) return { kicker: 'PATCH TUESDAY REPORTS', title: 'Patch Tuesday reports', subtitle: PATCH_INDEX_SUBTITLE, alt: 'Patch Tuesday reports' };
    if (parts.length === 3 && patchMonths(now).includes(parts[2])) {
      const label = patchMonthLabel(parts[2]);
      return { kicker: 'PATCH TUESDAY REPORT', title: label, subtitle: `Microsoft's ${label} security updates with KEV status and EPSS for every CVE.`, alt: `Patch Tuesday report for ${label}` };
    }
  }
  return null;
}

/** Absolute URL of a page's own preview image, or undefined when it uses the shared one. */
export function ogImageForPath(pathname: string, now: Date = new Date()): string | undefined {
  const clean = pathname.replace(/\/+$/, '');
  return ogCardForPath(clean, now) ? `${SITE_URL}${OG_PREFIX}${clean}.png` : undefined;
}

/** Inverse of ogImageForPath for the endpoint: "/og/guides/x.png" -> "/guides/x", or null. */
export function pagePathFromOgUrl(urlPath: string): string | null {
  const match = /^\/og(\/.+)\.png$/.exec(urlPath);
  return match ? match[1] : null;
}
