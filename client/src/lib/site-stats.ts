/**
 * Headline figures used in page copy, meta descriptions and llms.txt (WHA-104). Keep them here so
 * every page says the same thing. They are floors ("290,000+"), not live counts: crawled pages must
 * not query Postgres, and the live count is shown where it is cheap (the /cve list header).
 *
 * To update: count `SELECT count(*) FROM vulnerabilities`, round DOWN to the nearest 10,000, change
 * the number below and the same text in client/public/llms.txt. tests/unit/site-stats.test.ts fails
 * if llms.txt disagrees or a page types a CVE total by hand.
 * Last counted 2026-12-17: 294,936 CVEs.
 */
export const CVE_TOTAL_FLOOR = 290_000;
export const CVE_TOTAL_LABEL = `${CVE_TOTAL_FLOOR.toLocaleString('en-US')}+`;
