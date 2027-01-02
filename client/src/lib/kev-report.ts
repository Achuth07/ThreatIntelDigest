/**
 * The monthly CISA KEV report (WHA-30): month handling, the statistics, and the plain-English findings, all
 * worked out from the entries CISA added in a month. The page, the API and the server-rendered copy share
 * this, so the numbers cannot drift apart.
 * Keep this file free of React and browser APIs, the server uses it too.
 */

export const KEV_REPORT_PATH = '/reports/kev';
/** The first month with a report. Later months appear on their own once they are over. */
export const KEV_REPORT_FIRST_MONTH = '2026-09';
/** A due date within this many days counts as a short deadline. */
export const SHORT_DEADLINE_DAYS = 14;

const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const MONTH_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export const reportPath = (month: string) => `${KEV_REPORT_PATH}/${month}`;
export const isMonthSlug = (value: string) => /^\d{4}-(0[1-9]|1[0-2])$/.test(value);

const parts = (month: string) => {
  const [year, m] = month.split('-').map(Number);
  return { year, m };
};

export const monthLabel = (month: string) => `${MONTH_NAMES[parts(month).m - 1]} ${parts(month).year}`;
export const monthShort = (month: string) => MONTH_SHORT[parts(month).m - 1];

/** Shifts a "YYYY-MM" month by a number of months (negative = earlier). */
export function shiftMonth(month: string, by: number): string {
  const { year, m } = parts(month);
  const index = year * 12 + (m - 1) + by;
  return `${Math.floor(index / 12)}-${String((index % 12) + 1).padStart(2, '0')}`;
}

/** The first day of the month and of the next one, as yyyy-mm-dd. Dates are UTC, like CISA's. */
export function monthRange(month: string): { start: string; end: string } {
  return { start: `${month}-01`, end: `${shiftMonth(month, 1)}-01` };
}

/** The most recent month that is over. */
export function lastCompleteMonth(now: Date): string {
  return shiftMonth(`${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}`, -1);
}

/** Months with a report, newest first. */
export function availableMonths(now: Date): string[] {
  const months: string[] = [];
  for (let month = lastCompleteMonth(now); month >= KEV_REPORT_FIRST_MONTH; month = shiftMonth(month, -1)) months.push(month);
  return months;
}

export const isReportMonth = (month: string, now: Date) => isMonthSlug(month) && availableMonths(now).includes(month);

// ---------------------------------------------------------------------------------------------
// Data

export interface KevReportEntry {
  cveId: string;
  vendor: string;
  product: string;
  name: string;
  /** yyyy-mm-dd */
  dateAdded: string;
  dueDate: string | null;
  /** Currently marked by CISA as used in ransomware campaigns. */
  ransomware: boolean;
  cvssScore: number | null;
  epss: number | null;
  /** NVD publication date, yyyy-mm-dd. */
  published: string | null;
}

export interface KevReportInput {
  month: string;
  entries: KevReportEntry[];
  /** Entries added in each of the 12 months ending with `month`, oldest first. */
  series: { month: string; count: number; ransomware: number }[];
  /** Vendors whose first KEV entry was added this month. */
  newVendors: string[];
  /** The whole catalog today. */
  catalog: { total: number; ransomware: number };
  /** The most recent change to any entry of the month, for the "updated" date. */
  updatedAt: string | null;
}

const DAY = 86_400_000;
const day = (iso: string) => Date.parse(`${iso.slice(0, 10)}T00:00:00Z`);

/** Days from NVD publication to KEV listing; negative when CISA listed it first. */
export const daysToKev = (entry: KevReportEntry): number | null => (entry.published ? Math.round((day(entry.dateAdded) - day(entry.published)) / DAY) : null);

export function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

export const TIMING_BUCKETS: { key: string; label: string; test: (days: number) => boolean }[] = [
  { key: 'before', label: 'Before NVD', test: (d) => d < 0 },
  { key: 'week', label: '0-7', test: (d) => d >= 0 && d <= 7 },
  { key: 'month', label: '8-30', test: (d) => d >= 8 && d <= 30 },
  { key: 'quarter', label: '31-90', test: (d) => d >= 31 && d <= 90 },
  { key: 'year', label: '91-365', test: (d) => d >= 91 && d <= 365 },
  { key: 'older', label: 'Over 1 year', test: (d) => d > 365 },
];

/** Endings CISA sometimes adds to a vendor's name and sometimes leaves out. */
const NAME_ENDING = / (labs?|systems|platforms|group|project|software|technologies|networks|inc|corp|corporation|ltd|limited|llc|gmbh)$/;

/**
 * What a KEV vendor name is compared by. CISA writes the same vendor in different ways ("Grafana" and
 * "Grafana Labs"), and sometimes puts two names in one field ("GLPI Project / Teclib"), so one name can
 * give several keys.
 */
export const vendorKeys = (name: string): string[] =>
  name
    .split(/ \/ | and /i)
    .map((part) => {
      let words = part.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
      while (NAME_ENDING.test(words)) words = words.replace(NAME_ENDING, '');
      return words.replace(/ /g, '');
    })
    .filter(Boolean);

/** Vendors whose first entry was added in `month`, leaving out those listed earlier under another form of the name. */
export function firstTimeVendors(vendors: { vendor: string; firstAdded: string }[], month: string): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  const oldestFirst = [...vendors].sort((a, b) => a.firstAdded.localeCompare(b.firstAdded) || a.vendor.localeCompare(b.vendor));
  for (const { vendor, firstAdded } of oldestFirst) {
    const keys = vendorKeys(vendor);
    const known = keys.some((key) => seen.has(key));
    keys.forEach((key) => seen.add(key));
    if (!known && firstAdded.slice(0, 7) === month) result.push(vendor);
  }
  return result.sort((a, b) => a.localeCompare(b));
}

export interface KevReport {
  month: string;
  label: string;
  total: number;
  previousTotal: number | null;
  /** Average per month over the 11 months before this one. */
  average: number | null;
  /** 1 = the busiest of the 12 months in `series`. */
  rank: number;
  series: KevReportInput['series'];
  vendors: { vendor: string; count: number; products: string[] }[];
  newVendors: string[];
  ransomware: { count: number; entries: KevReportEntry[]; catalogKnown: number; catalogTotal: number };
  timing: {
    median: number | null;
    withinWeek: number;
    beforeNvd: number;
    olderThanYear: number;
    buckets: { label: string; count: number }[];
    longest: { cveId: string; days: number } | null;
  };
  deadline: { median: number | null; short: number; none: number };
  severity: { critical: number; high: number; medium: number; low: number; unscored: number; epssMedian: number | null; epssHigh: number };
  entries: (KevReportEntry & { daysToKev: number | null })[];
  updatedAt: string | null;
  findings: string[];
}

const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;
const list = (items: string[]) => (items.length <= 2 ? items.join(' and ') : `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`);
const ordinal = (n: number) => ['first', 'second', 'third'][n - 1] ?? `${n}th`;
const pct = (part: number, whole: number) => (whole ? Math.round((part / whole) * 100) : 0);

export function buildKevReport(input: KevReportInput): KevReport {
  const { month, series } = input;
  const entries = input.entries.map((entry) => ({ ...entry, daysToKev: daysToKev(entry) }));
  const total = entries.length;

  const index = series.findIndex((s) => s.month === month);
  const previous = index > 0 ? series[index - 1] : null;
  const earlier = series.filter((s) => s.month !== month);
  const average = earlier.length ? earlier.reduce((sum, s) => sum + s.count, 0) / earlier.length : null;
  const rank = 1 + series.filter((s) => s.count > total).length;

  // Vendors, busiest first; ties by name so the order is stable.
  const byVendor = new Map<string, { count: number; products: Map<string, number> }>();
  for (const entry of entries) {
    const v = byVendor.get(entry.vendor) ?? { count: 0, products: new Map() };
    v.count++;
    v.products.set(entry.product, (v.products.get(entry.product) ?? 0) + 1);
    byVendor.set(entry.vendor, v);
  }
  const vendors = [...byVendor.entries()]
    .map(([vendor, v]) => ({ vendor, count: v.count, products: [...v.products.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([p]) => p).slice(0, 3) }))
    .sort((a, b) => b.count - a.count || a.vendor.localeCompare(b.vendor))
    .slice(0, 8);

  const ransomwareEntries = entries.filter((e) => e.ransomware);

  const days = entries.map((e) => e.daysToKev).filter((d): d is number => d !== null);
  const longest = entries.reduce<{ cveId: string; days: number } | null>((best, e) => (e.daysToKev !== null && (!best || e.daysToKev > best.days) ? { cveId: e.cveId, days: e.daysToKev } : best), null);
  const timing = {
    median: median(days),
    withinWeek: days.filter((d) => d <= 7).length,
    beforeNvd: days.filter((d) => d < 0).length,
    olderThanYear: days.filter((d) => d > 365).length,
    buckets: TIMING_BUCKETS.map((b) => ({ label: b.label, count: days.filter(b.test).length })),
    longest,
  };

  const windows = entries.filter((e) => e.dueDate).map((e) => Math.round((day(e.dueDate!) - day(e.dateAdded)) / DAY));
  const deadline = { median: median(windows), short: windows.filter((w) => w <= SHORT_DEADLINE_DAYS).length, none: entries.filter((e) => !e.dueDate).length };

  const scored = entries.filter((e) => e.cvssScore !== null);
  const epss = entries.filter((e) => e.epss !== null).map((e) => e.epss as number);
  const severity = {
    critical: scored.filter((e) => (e.cvssScore as number) >= 9).length,
    high: scored.filter((e) => (e.cvssScore as number) >= 7 && (e.cvssScore as number) < 9).length,
    medium: scored.filter((e) => (e.cvssScore as number) >= 4 && (e.cvssScore as number) < 7).length,
    low: scored.filter((e) => (e.cvssScore as number) < 4).length,
    unscored: total - scored.length,
    epssMedian: median(epss),
    epssHigh: epss.filter((v) => v >= 0.1).length,
  };

  const label = monthLabel(month);
  const findings: string[] = [];
  if (total === 0) {
    findings.push(`CISA added no vulnerabilities to the Known Exploited Vulnerabilities catalog in ${label}.`);
  } else {
    let first = `CISA added ${plural(total, 'vulnerability', 'vulnerabilities')} to the Known Exploited Vulnerabilities catalog in ${label}`;
    if (previous) {
      const delta = total - previous.count;
      const before = monthLabel(previous.month);
      first += delta === 0 ? `, the same as in ${before}` : `, ${Math.abs(delta).toLocaleString('en-US')} ${delta > 0 ? 'more' : 'fewer'} than in ${before}`;
    }
    first += '.';
    findings.push(first);
    if (average !== null) {
      const ratio = total / average;
      const direction = ratio >= 1.1 ? 'above' : ratio <= 0.9 ? 'below' : 'in line with';
      findings.push(`That is ${direction} the average of ${(Math.round(average * 10) / 10).toLocaleString('en-US')} a month over the previous ${earlier.length} months${rank <= 3 ? `, and ${rank === 1 ? 'the busiest' : `the ${ordinal(rank)} busiest`} of the last ${series.length} months` : ''}.`);
    }
    if (vendors.length) {
      const top = vendors.slice(0, 3).map((v) => `${v.vendor} (${v.count})`);
      findings.push(`Most additions came from ${list(top)}.`);
    }
    if (input.newVendors.length) {
      findings.push(`${plural(input.newVendors.length, 'vendor')} appeared in the catalog for the first time: ${list(input.newVendors.slice(0, 8))}${input.newVendors.length > 8 ? ` and ${input.newVendors.length - 8} more` : ''}.`);
    }
    findings.push(
      ransomwareEntries.length
        ? `${plural(ransomwareEntries.length, 'of the month\'s additions is', 'of the month\'s additions are')} currently marked as used in ransomware campaigns.`
        : 'None of the month\'s additions is currently marked as used in ransomware campaigns, though CISA can change that mark later.',
    );
    if (timing.median !== null) {
      findings.push(
        `The median time from NVD publication to KEV listing was ${plural(Math.round(timing.median), 'day')}. ${plural(timing.withinWeek, 'entry', 'entries')} (${pct(timing.withinWeek, days.length)}%) were listed within a week of publication, and ${timing.olderThanYear} ${timing.olderThanYear === 1 ? 'was' : 'were'} more than a year old.`,
      );
    }
    if (longest && longest.days > 365) {
      const years = longest.days / 365;
      findings.push(`The longest gap was ${longest.cveId}, listed ${years < 1.1 ? 'just over a year' : `${years.toFixed(1)} years`} after its CVE record was published.`);
    }
    findings.push(`${plural(severity.critical, 'addition')} had a CVSS v3 score of 9.0 or higher${severity.unscored ? `, and ${severity.unscored} had no CVSS v3 score yet` : ''}.`);
  }

  return {
    month,
    label,
    total,
    previousTotal: previous?.count ?? null,
    average,
    rank,
    series,
    vendors,
    newVendors: input.newVendors,
    ransomware: { count: ransomwareEntries.length, entries: ransomwareEntries, catalogKnown: input.catalog.ransomware, catalogTotal: input.catalog.total },
    timing,
    deadline,
    severity,
    entries,
    updatedAt: input.updatedAt,
    findings,
  };
}

export const KEV_REPORTS_ANSWER =
  "Every month CISA adds the vulnerabilities it has confirmed are being exploited to its Known Exploited Vulnerabilities (KEV) catalog. These reports count what was added each month: how many, from which vendors, how many are tied to ransomware, how long each flaw had been public, and how severe it was. Every number is worked out from the catalog data we sync daily.";

export const KEV_REPORT_METHOD = [
  'Source: the CISA Known Exploited Vulnerabilities catalog, synced by WhatCyber every day. A vulnerability belongs to the month in which CISA added it (UTC dates).',
  'A vendor counts as listed for the first time when no earlier entry has its name, allowing for different forms of the same name such as "Grafana" and "Grafana Labs". A company that was bought or renamed can still count as new.',
  "The ransomware mark is CISA's \"known ransomware campaign use\" field as it stands today. CISA can change it after an entry is listed, so a month's ransomware count can rise later.",
  "Days to KEV is the number of days between the CVE's publication date in the National Vulnerability Database (NVD) and the date CISA added it. A negative number means CISA listed the vulnerability before NVD published its record. The median is used because a few very old CVEs would distort an average.",
  'CVSS v3 scores come from NVD and EPSS scores from FIRST, as last synced. Entries with no CVSS v3 score are counted as unscored. CISA due dates are the deadlines it sets for US federal civilian agencies.',
];

export const kevReportCitation = (report: KevReport) =>
  `WhatCyber, "CISA KEV report: ${report.label}", https://www.whatcyber.com${reportPath(report.month)}. Data: CISA Known Exploited Vulnerabilities catalog.`;

/** Title and description for a monthly report, from its numbers. */
export function reportMeta(report: KevReport): { title: string; description: string } {
  const top = report.vendors.slice(0, 3).map((v) => `${v.vendor} (${v.count})`);
  const parts = [`In ${report.label} CISA added ${plural(report.total, 'vulnerability', 'vulnerabilities')} to its Known Exploited Vulnerabilities catalog.`];
  if (top.length) parts.push(`Most additions: ${list(top)}.`);
  if (report.timing.median !== null) parts.push(`Median time from CVE publication to KEV listing: ${plural(Math.round(report.timing.median), 'day')}.`);
  parts.push(`${report.ransomware.count} marked as used in ransomware.`);
  return { title: `CISA KEV Report ${report.label}: ${report.total} New Exploited Vulnerabilities | WhatCyber`, description: parts.join(' ') };
}

export function reportCsv(entries: KevReport['entries']): string {
  const cell = (value: string | number | boolean | null) => {
    const text = value === null ? '' : String(value);
    // Only text can be read as a formula; a negative number such as -2 days is just a number.
    const safe = typeof value === 'string' && /^[=+\-@\t\r]/.test(text) ? `'${text}` : text;
    return /[",\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
  };
  const rows = entries.map((e) => [e.cveId, e.vendor, e.product, e.name, e.dateAdded, e.dueDate, e.ransomware ? 'Known' : 'Unknown', e.cvssScore, e.epss, e.published, e.daysToKev]);
  return [['CVE', 'Vendor', 'Product', 'Name', 'Date added', 'CISA due date', 'Ransomware use', 'CVSS v3', 'EPSS', 'NVD published', 'Days to KEV'], ...rows].map((row) => row.map(cell).join(',')).join('\n');
}
