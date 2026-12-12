/**
 * The three charts of a KEV report (WHA-30), as SVG strings, shared by the page and the server-rendered copy.
 * Keep this file free of React and browser APIs, the server uses it too.
 */

import { barChartSvg, columnChartSvg } from './svg-charts.js';
import { monthLabel, monthShort, type KevReport } from './kev-report.js';

export interface KevReportCharts {
  monthly: string;
  vendors: string | null;
  timing: string | null;
}

export function kevReportCharts(report: KevReport): KevReportCharts {
  const first = report.series[0];
  const last = report.series[report.series.length - 1];

  const monthly = columnChartSvg({
    id: 'kev-monthly',
    title: `Vulnerabilities added to the CISA KEV catalog each month, ${monthLabel(first.month)} to ${monthLabel(last.month)}`,
    description: `Column chart. ${report.series.map((s) => `${monthLabel(s.month)}: ${s.count}`).join('; ')}.`,
    data: report.series.map((s) => ({ label: monthShort(s.month), value: s.count, highlight: s.month === report.month, title: `${monthLabel(s.month)}: ${s.count} added, ${s.ransomware} marked as used in ransomware` })),
  });

  const vendors = report.vendors.length
    ? barChartSvg({
        id: 'kev-vendors',
        title: `Vendors with the most KEV additions in ${report.label}`,
        description: `Bar chart. ${report.vendors.map((v) => `${v.vendor}: ${v.count}`).join('; ')}.`,
        data: report.vendors.map((v) => ({ label: v.vendor, value: v.count, title: `${v.vendor}: ${v.count}${v.products.length ? ` (${v.products.join(', ')})` : ''}` })),
      })
    : null;

  const withDays = report.timing.buckets.reduce((sum, b) => sum + b.count, 0);
  const timing = withDays
    ? columnChartSvg({
        id: 'kev-timing',
        title: `Days from NVD publication to KEV listing for the ${withDays} entries added in ${report.label}`,
        description: `Column chart. ${report.timing.buckets.map((b) => `${/^\d/.test(b.label) ? `${b.label} days` : b.label}: ${b.count}`).join('; ')}.`,
        data: report.timing.buckets.map((b) => ({ label: b.label, value: b.count })),
        width: 460,
        height: 240,
      })
    : null;

  return { monthly, vendors, timing };
}
