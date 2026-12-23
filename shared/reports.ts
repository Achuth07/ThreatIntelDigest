import type { AlertChangeType } from './alerts.js';

// Scheduled project reports (WHA-90), shared by the job, the API and the client. A report covers the
// last full day or week in the project's timezone, and is stored whole (migrations/030_reports.sql),
// so it keeps showing what was true when it was made.

export const REPORT_PERIODS = ['daily', 'weekly'] as const;
export type ReportPeriod = (typeof REPORT_PERIODS)[number];

/** Most entries stored per section, most urgent first. `counts` always has the full numbers. */
export const REPORT_CVE_LIMIT = 200;
export const REPORT_NEWS_LIMIT = 30;

export interface ReportCve {
  id: string;
  /** CISA's name for it, when it is in KEV. */
  name: string | null;
  description: string | null;
  cvss: number | null;
  epss: number | null;
  kev: boolean;
  ransomware: boolean;
  changes: AlertChangeType[];
  /** The follows it matched. */
  matched: string[];
}
export interface ReportDue { id: string; name: string; dueDate: string; ransomware: boolean; matched: string[] }
export interface ReportStory { title: string; url: string; source: string; publishedAt: string; matched: string[] }
export interface ReportActor {
  slug: string;
  name: string;
  followed: boolean;
  /** Stories in the period that name the actor. */
  stories: number;
  /** CVEs in this report that the actor is known to have used. */
  cves: string[];
}

export interface ReportContent {
  counts: { cves: number; newCves: number; critical: number; kevAdded: number; due: number; news: number };
  cves: ReportCve[];
  due: ReportDue[];
  news: ReportStory[];
  actors: ReportActor[];
}

export interface ReportSummary {
  overview: string;
  points: string[];
  /** 'ai' when a model wrote the descriptions in it; 'basic' when it has only the report's own facts. */
  source: 'ai' | 'basic';
}

export interface ReportListItem {
  id: string;
  period: ReportPeriod;
  timezone: string;
  /** First and last day covered, as dates in the report's timezone. */
  startsOn: string;
  endsOn: string;
  counts: ReportContent['counts'];
  createdAt: string;
}
export interface Report extends ReportListItem { content: ReportContent; summary: ReportSummary }

export interface ReportSettings { daily: boolean; weekly: boolean; timezone: string }
export const DEFAULT_REPORT_SETTINGS: ReportSettings = { daily: false, weekly: false, timezone: 'UTC' };

export function validTimezone(value: unknown): value is string {
  // Names only ("Europe/London", "UTC"): offsets such as "+05:30" mean the opposite in Postgres.
  if (typeof value !== 'string' || value.length > 64 || !/^[A-Za-z][A-Za-z0-9_+/-]*$/.test(value)) return false;
  try { new Intl.DateTimeFormat('en-US', { timeZone: value }); return true; } catch { return false; }
}

export function checkReportSettings(input: any): { ok: true; settings: ReportSettings } | { ok: false; field: string; message: string } {
  if (typeof input?.daily !== 'boolean') return { ok: false, field: 'daily', message: 'daily must be true or false.' };
  if (typeof input?.weekly !== 'boolean') return { ok: false, field: 'weekly', message: 'weekly must be true or false.' };
  if (!validTimezone(input?.timezone)) return { ok: false, field: 'timezone', message: 'Choose a timezone such as Europe/London.' };
  return { ok: true, settings: { daily: input.daily, weekly: input.weekly, timezone: input.timezone } };
}

/** "2026-12-22" as "22 December 2026". */
export const reportDate = (date: string) => new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${date}T00:00:00Z`));

/** "22 December 2026", or "14 to 20 December 2026" for a week. */
export function reportRange(report: Pick<ReportListItem, 'startsOn' | 'endsOn'>): string {
  const format = (date: string, options: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat('en-GB', { ...options, timeZone: 'UTC' }).format(new Date(`${date}T00:00:00Z`));
  const full = format(report.endsOn, { day: 'numeric', month: 'long', year: 'numeric' });
  if (report.startsOn === report.endsOn) return full;
  const sameMonth = report.startsOn.slice(0, 7) === report.endsOn.slice(0, 7);
  const sameYear = report.startsOn.slice(0, 4) === report.endsOn.slice(0, 4);
  return `${format(report.startsOn, { day: 'numeric', ...(sameMonth ? {} : { month: 'long' }), ...(sameYear ? {} : { year: 'numeric' }) })} to ${full}`;
}

export const reportTitle = (report: Pick<ReportListItem, 'period' | 'startsOn' | 'endsOn'>) =>
  `${report.period === 'daily' ? 'Daily' : 'Weekly'} report, ${reportRange(report)}`;
