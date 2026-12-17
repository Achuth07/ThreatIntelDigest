/**
 * The monthly Patch Tuesday report (WHA-27): month and date handling, the report's shape, and the
 * plain-English text. The page, the API and the server-rendered copy share this, so the numbers cannot
 * drift apart. The data itself comes from Microsoft's Security Update Guide (see
 * server/services/patch-tuesday.ts), joined with CISA KEV and FIRST EPSS as WhatCyber holds them.
 * Keep this file free of React and browser APIs, the server uses it too.
 */

export const PATCH_TUESDAY_PATH = '/reports/patch-tuesday';
/** The first month with a report. Later months appear on their own once Patch Tuesday has passed. */
export const PATCH_TUESDAY_FIRST_MONTH = '2026-10';
/** Exploit and KEV flags are refreshed daily for this many days after the release. */
export const PATCH_TUESDAY_REFRESH_DAYS = 14;

const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

export const patchTuesdayReportPath = (month: string) => `${PATCH_TUESDAY_PATH}/${month}`;
export const isMonthSlug = (value: string) => /^\d{4}-(0[1-9]|1[0-2])$/.test(value);

const parts = (month: string) => {
  const [year, m] = month.split('-').map(Number);
  return { year, m };
};

export const monthLabel = (month: string) => `${MONTH_NAMES[parts(month).m - 1]} ${parts(month).year}`;

export function shiftMonth(month: string, by: number): string {
  const { year, m } = parts(month);
  const index = year * 12 + (m - 1) + by;
  return `${Math.floor(index / 12)}-${String((index % 12) + 1).padStart(2, '0')}`;
}

/** Patch Tuesday is the second Tuesday of the month. Returns yyyy-mm-dd (UTC). */
export function patchTuesdayDate(month: string): string {
  const { year, m } = parts(month);
  const firstDow = new Date(Date.UTC(year, m - 1, 1)).getUTCDay(); // 0 = Sunday
  const firstTuesday = 1 + ((2 - firstDow + 7) % 7);
  return `${month}-${String(firstTuesday + 7).padStart(2, '0')}`;
}

/** Months with a report, newest first: every month from the first one whose Patch Tuesday has begun (UTC). */
export function availableMonths(now: Date): string[] {
  const today = now.toISOString().slice(0, 10);
  const months: string[] = [];
  for (let month = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}`; month >= PATCH_TUESDAY_FIRST_MONTH; month = shiftMonth(month, -1)) {
    if (patchTuesdayDate(month) <= today) months.push(month);
  }
  return months;
}

export const isReportMonth = (month: string, now: Date) => isMonthSlug(month) && availableMonths(now).includes(month);

// ---------------------------------------------------------------------------------------------
// Data

export interface PatchTuesdayRow {
  cve: string;
  title: string;
  /** The highest severity Microsoft gives it: Critical, Important, Moderate, Low, or null. */
  severity: string | null;
  /** Microsoft's impact type, such as Remote Code Execution. */
  impact: string | null;
  cvss: number | null;
  exploited: boolean;
  disclosed: boolean;
  inKev: boolean;
  kevAdded: string | null;
  epss: number | null;
}

export interface PatchTuesdayReport {
  month: string;
  label: string;
  releaseDate: string;
  /** When WhatCyber built this snapshot, and when Microsoft last revised its document. */
  generatedAt: string;
  sourceUpdated: string | null;
  /** CVEs Microsoft first released on Patch Tuesday, and how they split. */
  total: number;
  azureLinux: number;
  microsoft: number;
  /** Counts for the Microsoft-product CVEs (not the Azure Linux ones). */
  severity: { critical: number; important: number; moderate: number; low: number; unrated: number };
  impacts: { label: string; count: number }[];
  /** Whole-release counts. */
  exploitedCount: number;
  disclosedCount: number;
  kevCount: number;
  /** Microsoft-product CVEs with an EPSS of 10% or more, out of those that have an EPSS score. */
  epss10: number;
  epssKnown: number;
  /** Flagged exploited by Microsoft, then publicly disclosed only. */
  exploited: PatchTuesdayRow[];
  disclosed: PatchTuesdayRow[];
  /** The Microsoft-product CVEs with the highest EPSS that are not exploited. */
  topEpss: PatchTuesdayRow[];
}

export interface PatchTuesdayIndexRow {
  month: string;
  label: string;
  releaseDate: string;
  total: number;
  microsoft: number;
  azureLinux: number;
  exploitedCount: number;
}

const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;
export const pct = (value: number | null) => (value === null ? 'not scored' : `${(value * 100).toFixed(value < 0.1 ? 1 : 0)}%`);

export const PATCH_TUESDAY_ANSWER =
  "Microsoft releases its security updates on the second Tuesday of each month, known as Patch Tuesday. These reports count what Microsoft released each time, straight from its Security Update Guide, and add what WhatCyber knows about each flaw: whether CISA lists it as exploited and how likely exploitation is. Counts for the same Patch Tuesday differ between news sites, so every report says exactly how it counts.";

export const PATCH_TUESDAY_METHOD = [
  "Source: Microsoft's Security Update Guide (the MSRC CVRF feed). A CVE belongs to a Patch Tuesday when the first revision of its entry is dated that day (UTC). Entries released on other days of the month, and advisories without a CVE ID, are not counted.",
  'Azure Linux: Microsoft tags some entries as Mariner, the former name of Azure Linux. These are fixes in the open source packages that distribution ships. They are counted in the total but shown separately, because whether they are included changes the total. Severity and impact figures cover the Microsoft-product CVEs only.',
  "Exploited and publicly disclosed are Microsoft's own flags. Microsoft can set them after Patch Tuesday, so these numbers are as of the date the snapshot was built, and a report can show more exploited CVEs than were known on the day. The snapshot is rebuilt each day for 14 days after the release.",
  "KEV status is from the CISA Known Exploited Vulnerabilities catalog and EPSS from FIRST, both as last synced by WhatCyber. A CVE that WhatCyber does not hold yet has no EPSS score and is left out of the EPSS figures. CVSS scores shown are Microsoft's.",
];

export const patchTuesdayCitation = (report: PatchTuesdayReport) =>
  `WhatCyber, "Patch Tuesday report: ${report.label}", https://www.whatcyber.com${patchTuesdayReportPath(report.month)}. Data: Microsoft Security Update Guide, CISA KEV, FIRST EPSS.`;

export function patchTuesdayAnswer(report: PatchTuesdayReport): string {
  const parts = [
    `Microsoft's Patch Tuesday on ${formatDay(report.releaseDate)} fixed ${plural(report.total, 'CVE')}: ${report.microsoft.toLocaleString('en-US')} in Microsoft products and ${report.azureLinux.toLocaleString('en-US')} in Azure Linux.`,
    `${plural(report.severity.critical, 'Microsoft-product CVE')} ${report.severity.critical === 1 ? 'is' : 'are'} rated Critical.`,
  ];
  parts.push(
    report.exploitedCount === 0
      ? 'Microsoft has flagged none as exploited.'
      : `Microsoft has flagged ${plural(report.exploitedCount, 'CVE')} as exploited${report.kevCount ? `, and ${report.kevCount} ${report.kevCount === 1 ? 'is' : 'are'} in the CISA KEV catalog` : ''}.`,
  );
  return parts.join(' ');
}

export function formatDay(iso: string): string {
  const d = new Date(`${iso}T00:00:00Z`);
  return `${d.getUTCDate()} ${MONTH_NAMES[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
}

export function patchTuesdayMeta(report: PatchTuesdayReport): { title: string; description: string } {
  return {
    title: `Patch Tuesday ${report.label}: ${report.total.toLocaleString('en-US')} CVEs, ${report.exploitedCount} Exploited | WhatCyber`,
    description: `${patchTuesdayAnswer(report)} With KEV status and EPSS for each flaw, and how the count is made.`.slice(0, 300),
  };
}

export function patchTuesdayFaq(report: PatchTuesdayReport): { question: string; answer: string }[] {
  return [
    { question: `How many vulnerabilities did Microsoft patch in ${report.label}?`, answer: patchTuesdayAnswer(report) },
    {
      question: `Why do news sites give different totals for ${report.label} Patch Tuesday?`,
      answer: `Totals depend on what is counted. WhatCyber counts every CVE whose Microsoft entry was first released on ${formatDay(report.releaseDate)}, ${report.total.toLocaleString('en-US')} in all. ${report.azureLinux.toLocaleString('en-US')} of them are Azure Linux package fixes, so the Microsoft-product count is ${report.microsoft.toLocaleString('en-US')}. A site that leaves Azure Linux out will report a lower total than one that includes it.`,
    },
    {
      question: 'Which Patch Tuesday vulnerabilities should I fix first?',
      answer:
        'Start with any CVE Microsoft flags as exploited or that is in the CISA KEV catalog, then the ones with the highest EPSS. Raise any CVE that affects an internet-facing system. The CVE prioritiser on WhatCyber ranks a pasted list this way.',
    },
  ];
}
