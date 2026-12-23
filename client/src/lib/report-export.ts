import { ALERT_CHANGE_TYPES } from '@shared/alerts';
import { reportDate, reportTitle, type Report } from '@shared/reports';

// Project reports as files (WHA-90), made in the browser from the report on screen.

const SITE = 'https://www.whatcyber.com';

/** Quotes a CSV cell. Spreadsheets run cells that start with = + - @ as formulas, and headlines are other people's text. */
export function csvCell(value: unknown): string {
  let text = value === null || value === undefined ? '' : String(value);
  if (/^[\s]*[=+\-@]/.test(text) && typeof value !== 'number') text = `'${text}`;
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/** Every entry of the report as one table; `section` says what a row is. */
export function reportCsv(report: Report): string {
  const { cves, due, news, actors } = report.content;
  const rows: unknown[][] = [
    ['section', 'id', 'title', 'cvss', 'epss', 'in_cisa_kev', 'used_in_ransomware', 'changes', 'due_date', 'matched', 'url'],
    ...cves.map((c) => ['cve', c.id, c.name ?? c.description, c.cvss, c.epss, c.kev, c.ransomware, c.changes.map((t) => ALERT_CHANGE_TYPES[t]).join('; '), '', c.matched.join('; '), `${SITE}/cve/${c.id}`]),
    ...due.map((d) => ['cisa_due_date', d.id, d.name, '', '', true, d.ransomware, '', d.dueDate, d.matched.join('; '), `${SITE}/cve/${d.id}`]),
    ...news.map((n) => ['news', '', n.title, '', '', '', '', '', '', n.matched.join('; '), n.url]),
    ...actors.map((a) => ['actor', a.slug, a.name, '', '', '', '', '', '', a.cves.join('; '), `${SITE}/threat-actors/${a.slug}`]),
  ];
  return rows.map((row) => row.map(csvCell).join(',')).join('\r\n') + '\r\n';
}

/** The PDF's built-in fonts only have Western European characters; anything else would come out garbled. */
export const pdfText = (text: string) => text
  .replace(/[‘’‚′]/g, "'").replace(/[“”„″]/g, '"').replace(/[‐‑‒–—−]/g, '-').replace(/…/g, '...').replace(/[\u00a0\u2000-\u200b\u202f]/g, ' ')
  .normalize('NFC').replace(/[^\x20-\x7e\u00a1-\u00ff]/g, (ch) => ch.normalize('NFKD').replace(/[^\x20-\x7e]/g, '') || '?');

/** Most CVEs listed in the PDF. The CSV has every one the report holds. */
const PDF_CVES = 60;

export async function reportPdf(report: Report, projectName: string): Promise<Blob> {
  const { jsPDF } = await import('jspdf');
  const doc = new jsPDF({ unit: 'pt', format: 'a4' });
  const margin = 48, width = doc.internal.pageSize.getWidth() - margin * 2, bottom = doc.internal.pageSize.getHeight() - 56;
  let y = margin;

  const write = (text: string, { size = 10, bold = false, color = '#1e293b', indent = 0, after = 4, url }: { size?: number; bold?: boolean; color?: string; indent?: number; after?: number; url?: string } = {}) => {
    const style = () => { doc.setFont('helvetica', bold ? 'bold' : 'normal'); doc.setFontSize(size); doc.setTextColor(color); };
    style();
    for (const line of doc.splitTextToSize(pdfText(text), width - indent) as string[]) {
      if (y + size > bottom) { doc.addPage(); y = margin; style(); }
      y += size * 1.3;
      if (url) doc.textWithLink(line, margin + indent, y, { url });
      else doc.text(line, margin + indent, y);
    }
    y += after;
  };
  // Keeps a heading with the start of its section.
  const heading = (text: string) => { if (y + 70 > bottom) { doc.addPage(); y = margin; } y += 10; write(text, { size: 13, bold: true, color: '#0e7490', after: 4 }); };

  const { counts, cves, due, news, actors } = report.content;
  write('WhatCyber', { size: 10, bold: true, color: '#0891b2', after: 2 });
  write(projectName, { size: 18, bold: true, after: 0 });
  write(`${reportTitle(report)} (${report.timezone})`, { size: 11, color: '#64748b', after: 8 });
  write(report.summary.overview, { size: 11, after: 6 });
  for (const point of report.summary.points) write(`- ${point}`, { indent: 8 });
  if (report.summary.source === 'ai') write('Descriptions in this summary were written by AI from the data in this report. Counts, scores, KEV status and dates come from the data.', { size: 8, color: '#64748b' });

  if (cves.length) {
    heading(`CVEs (${counts.cves.toLocaleString('en-US')})`);
    for (const c of cves.slice(0, PDF_CVES)) {
      write(c.name ? `${c.id}: ${c.name}` : c.id, { bold: true, color: '#0e7490', after: 0, url: `${SITE}/cve/${c.id}` });
      write([c.cvss === null ? 'Not scored yet' : `CVSS ${c.cvss.toFixed(1)}`, ...(c.kev ? ['In CISA KEV'] : []), ...(c.ransomware ? ['Used in ransomware'] : []), ...c.changes.map((t) => ALERT_CHANGE_TYPES[t]), `Follows: ${c.matched.join(', ')}`].join(' · '), { size: 8.5, color: '#64748b', after: c.description ? 0 : 6 });
      if (c.description) write(c.description, { size: 9, after: 6 });
    }
    if (counts.cves > PDF_CVES) write(`${(counts.cves - Math.min(PDF_CVES, cves.length)).toLocaleString('en-US')} more CVEs are not listed here.`, { size: 9, color: '#64748b' });
  }
  if (due.length) {
    heading('CISA due dates');
    for (const d of due) write(`${reportDate(d.dueDate)}: ${d.id}, ${d.name}`, { url: `${SITE}/cve/${d.id}` });
  }
  if (actors.length) {
    heading('Threat actors');
    for (const a of actors) write(`${a.name}: ${[...(a.stories ? [`${a.stories} ${a.stories === 1 ? 'story' : 'stories'} in this period`] : []), ...(a.cves.length ? [`known to have used ${a.cves.join(', ')}`] : [])].join('; ')}`);
  }
  if (news.length) {
    heading(`News (${counts.news.toLocaleString('en-US')})`);
    for (const n of news) write(`${n.title} (${n.source})`, n.url ? { url: n.url } : {});
  }
  const pages = doc.getNumberOfPages();
  for (let page = 1; page <= pages; page++) {
    doc.setPage(page);
    doc.setFont('helvetica', 'normal'); doc.setFontSize(8); doc.setTextColor('#94a3b8');
    doc.text(`${pdfText(projectName)} · page ${page} of ${pages}`, margin, doc.internal.pageSize.getHeight() - 28);
  }
  return doc.output('blob');
}

export const reportFileName = (report: Report, projectSlug: string, extension: 'csv' | 'pdf') => `whatcyber-${projectSlug}-${report.period}-${report.startsOn}.${extension}`;

export function downloadFile(name: string, data: Blob) {
  const url = URL.createObjectURL(data);
  const link = Object.assign(document.createElement('a'), { href: url, download: name });
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
