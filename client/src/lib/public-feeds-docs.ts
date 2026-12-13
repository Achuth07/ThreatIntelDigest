/**
 * What the public feeds are and the rules for using them (WHA-31). One source for the /feeds page,
 * its server-rendered copy and the feed code itself, so the limits and the attribution text on the
 * page are the ones the server enforces. Keep this file free of React and browser APIs.
 */

export const FEEDS_PATH = '/feeds';
export const FEEDS_ORIGIN = 'https://www.whatcyber.com';

/** CDN cache time; a feed never changes faster than this for readers. */
export const FEED_CACHE_MINUTES = 15;
/** Limits per IP address on requests that reach our servers (the CDN answers most). */
export const FEED_LIMIT_PER_MINUTE = 60;
export const FEED_LIMIT_PER_HOUR = 600;
export const FEED_SIZE = 50;

export const FEED_ATTRIBUTION = `Data from WhatCyber (${FEEDS_ORIGIN}), built on CISA KEV, NVD and FIRST EPSS. Reuse requires a visible link to ${FEEDS_ORIGIN}.`;

export interface FeedDoc {
  slug: 'kev' | 'critical-cves';
  name: string;
  summary: string;
  fields: string[];
}

export const FEED_DOCS: FeedDoc[] = [
  {
    slug: 'kev',
    name: 'New CISA KEV entries',
    summary: `The ${FEED_SIZE} newest vulnerabilities in the CISA Known Exploited Vulnerabilities catalog, newest first. An item appears the day CISA adds the CVE.`,
    fields: ['cve', 'vendor', 'product', 'name', 'date_added', 'due_date (CISA federal deadline)', 'known_ransomware_use', 'cvss_v3', 'epss'],
  },
  {
    slug: 'critical-cves',
    name: 'Critical CVEs',
    summary: `The ${FEED_SIZE} most recently published CVEs with a CVSS v3 base score of 9.0 or higher, newest first.`,
    fields: ['cve', 'description (shortened)', 'cvss_v3', 'epss', 'vendors', 'in_kev (whether CISA lists it as exploited)', 'published'],
  },
];

export const feedUrl = (slug: string, format: 'xml' | 'json') => `${FEEDS_ORIGIN}/feeds/${slug}.${format}`;

export const FEEDS_ANSWER = `WhatCyber publishes two public feeds, one of new CISA KEV entries and one of critical CVEs. Each comes as RSS 2.0 for feed readers and as JSON Feed 1.1 with extra fields for scripts. No account or key is needed.`;

export const FEEDS_RULES: string[] = [
  `Link back. If you republish or build on the data, show a visible link to ${FEEDS_ORIGIN}. The same line is in every feed as its copyright (RSS) or _whatcyber.attribution (JSON).`,
  `Poll gently. Feeds are cached for ${FEED_CACHE_MINUTES} minutes, so asking more often returns the same data. Requests that reach our servers are limited to ${FEED_LIMIT_PER_MINUTE} a minute and ${FEED_LIMIT_PER_HOUR} an hour for each IP address. Going over returns 429 with a Retry-After header.`,
  `Send conditional requests if your client supports them, and identify your tool in the User-Agent.`,
  `The data is provided as it is. Check the CVE page or the CISA catalog before you act on an entry, and do not use it as your only source for patching decisions.`,
];

export const FEEDS_FAQ: { question: string; answer: string }[] = [
  {
    question: 'Do I need an account or an API key?',
    answer: 'No. The feeds are plain GET requests. They allow cross-origin requests from any website, so you can also read them from browser code.',
  },
  {
    question: 'How often do the feeds update?',
    answer: `CISA's catalog is fetched once a day and NVD scores are synced hourly, and each feed is cached for ${FEED_CACHE_MINUTES} minutes. Checking a few times a day is plenty for KEV; hourly suits the critical CVE feed.`,
  },
  {
    question: 'Which format should I use?',
    answer: 'Use RSS for feed readers, Slack and Teams feed apps, and newsletters. Use JSON Feed for scripts: each item has a _whatcyber object with typed fields such as the CVSS score, the EPSS probability and the CISA due date.',
  },
  {
    question: 'Where does the data come from?',
    answer: 'KEV entries come from the CISA Known Exploited Vulnerabilities catalog, CVSS scores and publication dates from the National Vulnerability Database, and exploitation probabilities from FIRST EPSS.',
  },
  {
    question: 'Is there a full API?',
    answer: 'Not publicly yet. These feeds cover the most requested data while the wider API is in private use.',
  },
];

export const FEED_EXAMPLE_JSON = `{
  "version": "https://jsonfeed.org/version/1.1",
  "title": "WhatCyber: new CISA KEV entries",
  "feed_url": "${feedUrl('kev', 'json')}",
  "items": [
    {
      "id": "${FEEDS_ORIGIN}/cve/CVE-2024-0001",
      "url": "${FEEDS_ORIGIN}/cve/CVE-2024-0001",
      "title": "CVE-2024-0001: Fortinet FortiOS",
      "date_published": "2024-03-05T00:00:00.000Z",
      "_whatcyber": {
        "cve": "CVE-2024-0001",
        "vendor": "Fortinet",
        "due_date": "2024-03-26",
        "known_ransomware_use": true,
        "cvss_v3": 9.8,
        "epss": 0.94
      }
    }
  ]
}`;
