// The figures on /dashboard (WHA-114), built by server/services/dashboard.ts.

export interface SeverityYear { year: number; critical: number; high: number; medium: number; low: number; unscored: number }
export interface YearCount { year: number; count: number }
export interface MonthCount { month: string; count: number }
export interface RankedCount { name: string; value: number }

export interface DashboardOverview {
  generatedAt: string;
  /** The year the "this year" figures cover. */
  year: number;
  /** Every CVE stored, as shown on /cve. */
  totalCves: number;
  /** Published so far this year, and in the same part of last year. */
  thisYear: { cves: number; critical: number };
  samePeriodLastYear: { cves: number; critical: number };
  kev: { total: number; addedThisYear: number; ransomware: number; byYear: YearCount[] };
  /** CVEs published each year since 1999, without rejected ones. */
  yearly: YearCount[];
  severity: SeverityYear[];
  /** The last 24 months, oldest first; the last one is still running. */
  monthly: MonthCount[];
  vendors: { slug: string; name: string; cves: number; cvesThisYear: number; kev: number }[];
  products: { name: string; vendorSlug: string; vendorName: string; hasVendorPage: boolean; cves: number; cvesThisYear: number }[];
  weaknesses: { cweId: string; name: string; cveCount: number; kevCount: number }[];
  industries: RankedCount[];
  /** Samples per malware family, by number of days back. */
  malware: Record<MalwareWindow, RankedCount[]>;
}

export const MALWARE_WINDOWS = ['7', '30', '90', '365'] as const;
export type MalwareWindow = (typeof MALWARE_WINDOWS)[number];
