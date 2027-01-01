/**
 * Server-rendered page content (WHA-17 phase 2).
 *
 * Builds the readable body of a public page as plain HTML, so crawlers and AI bots that do not run
 * JavaScript see the real content, and visitors see text straight away on a slow connection. The
 * React app then loads, builds the full interactive page, and replaces this block (see
 * client/src/lib/ssr-handoff.ts). Pure string work over data passed in, so it needs no database.
 *
 * Keep this in step with what the pages show: same facts, simpler layout.
 */

import { PATCH_TUESDAY_ANSWER, PATCH_TUESDAY_METHOD, formatDay as patchDay, patchTuesdayAnswer, patchTuesdayCitation, patchTuesdayFaq, patchTuesdayReportPath, pct, type PatchTuesdayIndexRow, type PatchTuesdayReport, type PatchTuesdayRow } from '../../client/src/lib/patch-tuesday.js';
import { GUIDES, GUIDES_PATH, GUIDES_INTRO, GUIDE_AUTHOR, authorPath, formatDay, guidePath, profileLabel, type Guide } from '../../client/src/lib/guides.js';
import { ACTORS_HUB, CVE_HUB, CWE_HUB, KEV_HUB, VENDORS_HUB, actorUrl, cveUrl, cweUrl, productUrl, vendorUrl } from '../../client/src/lib/urls.js';
import { LANDING_FAQ } from '../../client/src/lib/jsonld.js';
import { CARD_COVER, POST_COVER } from '../../client/src/lib/cover-image.js';
import type { CweHub, CweIndexRow, HubCve, HubKev, HubNews, ProductHub, SeverityCounts, VendorHub, VendorIndexRow } from './hub-data.js';
import { cveSummary, cveTimeline } from '../../client/src/lib/cve-summary.js';
import { DOC_PAGES, type DocPage } from '../../client/src/lib/docs/content.js';
import { API_TAGS, ENDPOINTS } from '../../client/src/lib/docs/endpoints.js';
import { markdownToHtml } from '../../client/src/lib/docs/markdown.js';
import { REFERENCE_PATH } from '../../client/src/lib/docs/meta.js';
import { KEV_ANSWER, KEV_FAQ } from '../../client/src/lib/kev-content.js';
import { EXPOSURE_ANSWER, EXPOSURE_FAQ } from '../../client/src/lib/exposure-content.js';
import { PRIORITISE_ANSWER, PRIORITISE_FAQ, PRIORITISE_RULES } from '../../client/src/lib/prioritise-content.js';
import { RANSOMWARE_ANSWER, RANSOMWARE_FAQ, RANSOMWARE_RULE } from '../../client/src/lib/ransomware-content.js';
import type { RansomwareGroupRow, RansomwareHub } from '../../client/src/lib/ransomware.js';
import {
  KEV_REPORTS_ANSWER,
  KEV_REPORT_FIRST_MONTH,
  KEV_REPORT_METHOD,
  KEV_REPORT_PATH,
  SHORT_DEADLINE_DAYS,
  kevReportCitation,
  lastCompleteMonth,
  monthLabel,
  reportPath,
  shiftMonth,
  type KevReport,
} from '../../client/src/lib/kev-report.js';
import { kevReportCharts } from '../../client/src/lib/kev-report-charts.js';
import type { KevReportIndexRow } from './kev-report.js';
import { GLOSSARY, GLOSSARY_INTRO, GLOSSARY_PATH, GLOSSARY_TOPICS, findTerm, termHeading, termPath, type GlossaryTerm } from '../../client/src/lib/glossary.js';
import { GLOSSARY_LINKS, type GlossaryContext } from '../../client/src/lib/glossary-links.js';
import { CVSS_TOOL_PATH, CVSS_VIEW_TEXT, cvssPath, faqFor, type CvssView } from '../../client/src/lib/cvss-content.js';
import { EXAMPLES_4, METRICS4, calculate4, parseVector4 } from '../../client/src/lib/cvss4.js';
import { EXAMPLES, METRICS, SEVERITY_RANGES, calculate, parseVector } from '../../client/src/lib/cvss.js';
import { HUB_ANSWERS, cveSources, isoDay, sourcesFor, type HubKind } from '../../client/src/lib/provenance.js';
import { pageList } from '../../client/src/lib/page-list.js';
import { factsSummary, tacticName, tacticRank, type ActorFacts } from '../../client/src/lib/actor-profile.js';
import type { CveActor } from './cve-actors.js';
import type { ActorProfile } from '../../client/src/lib/actor-profiles.js';
import { FEEDS_ANSWER, FEEDS_FAQ, FEEDS_RULES, FEED_DOCS, FEED_EXAMPLE_JSON, feedUrl } from '../../client/src/lib/public-feeds-docs.js';
import { ABOUT, CONTACT_INTRO, PRIVACY_BLOCKS, SOURCES_INTRO, TERMS_BLOCKS, type ContentBlock } from '../../client/src/lib/static-page-content.js';
import { portableTextToHtml, type PortableBlock } from './portable-text-html.js';
import { CVE_TOTAL_LABEL } from '../../client/src/lib/site-stats.js';

const esc = (value: unknown) =>
  String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

/** Only http(s) links are written out as links; anything else is text. */
const safeUrl = (value: unknown) => {
  const url = String(value ?? '').trim();
  return /^https?:\/\//i.test(url) ? url : null;
};

const formatDate = (value: unknown) => {
  if (!value) return '';
  const date = new Date(value as any);
  return Number.isNaN(date.getTime()) ? '' : date.toISOString().slice(0, 10);
};

/** MITRE descriptions carry markdown links and "(Citation: ...)" markers; show plain text. */
const plain = (text: unknown) =>
  String(text ?? '')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/\(Citation: [^)]+\)/g, '')
    .replace(/\s+/g, ' ')
    .trim();

const NAV = [
  { href: '/threatfeed', label: 'Threat feed' },
  { href: CVE_HUB, label: 'Latest CVEs' },
  { href: KEV_HUB, label: 'CISA KEV catalog' },
  { href: ACTORS_HUB, label: 'Threat actors' },
  { href: VENDORS_HUB, label: 'By vendor' },
  { href: CWE_HUB, label: 'By weakness' },
  { href: '/glossary', label: 'Glossary' },
  { href: '/guides', label: 'Guides' },
  { href: '/blog', label: 'Blog' },
];

// Dark page that matches the app, so the brief moment before the app takes over looks right. While
// this block is on screen the empty app container is parked off-screen (it still lays out normally).
// Once the app takes over, the block is hidden (not removed), see client/src/lib/ssr-handoff.ts.
const STYLE = `
#ssr-content{min-height:100vh;background:#0b1220;color:#cbd5e1;font:16px/1.6 Inter,'Inter Fallback',system-ui,-apple-system,sans-serif}
#ssr-content a{color:#2dd4bf}
#ssr-content header{border-bottom:1px solid #1e293b;padding:14px 20px;display:flex;flex-wrap:wrap;gap:8px 20px;align-items:center}
#ssr-content header strong{color:#f1f5f9;font-size:18px;margin-right:12px}
#ssr-content main{max-width:960px;margin:0 auto;padding:24px 20px 56px}
#ssr-content h1{color:#f1f5f9;font-size:30px;line-height:1.25;margin:8px 0 6px}
#ssr-content h2{color:#f1f5f9;font-size:20px;margin:28px 0 8px;border-bottom:1px solid #1e293b;padding-bottom:6px}
#ssr-content h3{color:#e2e8f0;font-size:17px;margin:18px 0 4px}
#ssr-content ul{padding-left:20px}
#ssr-content li{margin:4px 0}
#ssr-content table{border-collapse:collapse;width:100%;margin:12px 0}
#ssr-content th,#ssr-content td{border:1px solid #334155;padding:6px 10px;text-align:left}
#ssr-content blockquote{border-left:4px solid #2dd4bf;margin:16px 0;padding:4px 16px}
#ssr-content dl{display:grid;grid-template-columns:max-content 1fr;gap:6px 18px;margin:8px 0}
#ssr-content dt{color:#94a3b8}
#ssr-content .cover{margin:12px -4px}
#ssr-content .cover img{display:block;width:100%;height:auto}
#ssr-content .lede{font-size:20px}
#ssr-content .crumbs{font-size:14px;color:#94a3b8}
#ssr-content .tag{display:inline-block;border:1px solid #475569;border-radius:999px;padding:1px 10px;font-size:13px;margin-right:6px;color:#e2e8f0}
#ssr-content .warn{border-color:#ef4444;color:#fca5a5}
#ssr-content pre{background:#020617;border:1px solid #1e293b;border-radius:6px;padding:12px;overflow:auto;font-size:13px;line-height:1.5}
#ssr-content code{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:.9em}
#ssr-content footer{border-top:1px solid #1e293b;padding:16px 20px;font-size:14px;color:#94a3b8}
#ssr-content:not([data-handed-off]) ~ #root{position:absolute;left:-99999px;top:0;width:100%}
#ssr-content[data-handed-off]{visibility:hidden;position:absolute;left:-99999px;top:0;height:0;min-height:0;overflow:hidden}
`.replace(/\n/g, '');

/** When the page's data last changed and where it comes from (WHA-28). Same wording as the app. */
function provenance(kind: HubKind, latest?: unknown, label = 'Latest entry'): string {
  const day = isoDay(latest);
  const links = sourcesFor(kind)
    .map((source) => `<a href="${esc(source.url)}" rel="noopener">${esc(source.name)}</a>`)
    .join(', ');
  return `<p class="crumbs">${day ? `${esc(label)}: ${esc(day)}. ` : ''}Sources: ${links}.</p>`;
}

/** Links from a data page to the glossary terms it uses (WHA-25). */
const glossaryLine = (context: GlossaryContext) =>
  `<p class="crumbs">Terms explained: ${GLOSSARY_LINKS[context].map((t) => `<a href="${esc(termPath(t.slug))}">${esc(t.label)}</a>`).join(' &middot; ')}</p>`;

function shell(title: string, inner: string): string {
  return `<div id="ssr-content"><style>${STYLE}</style>
<header><strong>WhatCyber</strong><nav>${NAV.map((n) => `<a href="${esc(n.href)}">${esc(n.label)}</a>`).join(' &middot; ')}</nav></header>
<main>${inner}</main>
<footer>WhatCyber threat intelligence &middot; <a href="/docs">Developers</a> &middot; <a href="/about">About</a> &middot; <a href="/sources">Sources</a> &middot; <a href="/privacy">Privacy</a> &middot; <a href="/terms">Terms</a> &middot; <a href="/contact">Contact</a></footer>
</div>`;
}

// ---------------------------------------------------------------------------------------------
// CVE detail

export interface CveBodyData {
  id: string;
  /** Threat actors linked to this CVE: reported by ATT&CK or a CISA advisory, or only named in news about it. */
  actors?: Pick<CveActor, 'id' | 'slug' | 'name' | 'source' | 'confidence' | 'evidence' | 'evidenceUrl'>[];
  /** Vendor hubs that exist for this CVE's vendors, and CWE ids that have a hub (WHA-24). */
  vendorHubs?: { slug: string; name: string }[];
  cweHubIds?: string[];
  kev: {
    vendorProject: string;
    product: string;
    vulnerabilityName: string;
    dateAdded: unknown;
    shortDescription: string;
    requiredAction: string;
    dueDate: unknown;
    knownRansomwareCampaignUse: string | null;
    notes: string | null;
  } | null;
  nvd: {
    publishedDate: unknown;
    lastModifiedDate: unknown;
    status: string | null;
    cvssV3Score: number | null;
    cvssV3Severity: string | null;
    cvssV2Score: number | null;
    cvssV2Severity: string | null;
    cvssVector: string | null;
    epssScore: number | null;
    /** False when stored text exists but could not be read, so its absence says nothing. */
    contentKnown?: boolean;
    weaknesses: string[];
    vendors: string[];
    description: string;
    affectedProducts: { vendor?: string; product?: string; versions?: string[] }[];
    references: { url?: string; source?: string }[];
  } | null;
}

/** Reported links with the source's words, then actors that only appear in news, which is not attribution. */
function cveActorSections(cveId: string, actors: NonNullable<CveBodyData['actors']>): string {
  const reported = actors.filter((a) => a.source !== 'news');
  const inNews = actors.filter((a) => a.source === 'news');
  const link = (a: (typeof actors)[number]) => `<a href="${esc(actorUrl(a))}">${esc(a.name)}</a>`;
  const label = (a: (typeof actors)[number]) => (a.source === 'attack' ? 'MITRE ATT&amp;CK' : 'CISA advisory');
  return [
    reported.length
      ? `<h2>Threat actors reported to use this CVE</h2><ul>${reported
          .map((a) => `<li>${link(a)} (${a.evidenceUrl ? `<a href="${esc(safeUrl(a.evidenceUrl))}" rel="nofollow noopener">${label(a)}</a>` : label(a)}${a.confidence === 'low' ? ', which is unsure' : ''})${a.evidence ? `: &ldquo;${esc(a.evidence)}&rdquo;` : ''}</li>`)
          .join('')}</ul>`
      : '',
    inNews.length
      ? `<h2>Threat actors named in news about this CVE</h2><p>Groups mentioned in news articles that also name ${esc(cveId)}. This is not a confirmed attribution.</p><ul>${inNews.map((a) => `<li>${link(a)}</li>`).join('')}</ul>`
      : '',
  ].join('\n');
}

export function renderCveBody(data: CveBodyData): string {
  const { id, kev, nvd } = data;
  const vendor = kev?.vendorProject || (nvd?.vendors?.length ? nvd.vendors.join(', ') : '');
  const product = kev?.product || '';
  const description = plain(kev?.shortDescription || nvd?.description || '');

  const tags: string[] = [];
  if (kev) tags.push('<span class="tag warn">Actively exploited (CISA KEV)</span>');
  if (kev?.knownRansomwareCampaignUse === 'Known') tags.push('<span class="tag warn">Ransomware linked</span>');
  if (nvd?.cvssV3Severity) tags.push(`<span class="tag">${esc(nvd.cvssV3Severity)} severity</span>`);

  const facts: [string, string][] = [];
  if (nvd?.cvssV3Score != null) facts.push(['CVSS v3', `${nvd.cvssV3Score}${nvd.cvssV3Severity ? ` (${nvd.cvssV3Severity})` : ''}`]);
  if (nvd?.cvssV2Score != null) facts.push(['CVSS v2', `${nvd.cvssV2Score}${nvd.cvssV2Severity ? ` (${nvd.cvssV2Severity})` : ''}`]);
  if (nvd?.cvssVector) facts.push(['CVSS vector', nvd.cvssVector]);
  if (nvd?.publishedDate) facts.push(['Published', formatDate(nvd.publishedDate)]);
  if (nvd?.lastModifiedDate) facts.push(['Last modified', formatDate(nvd.lastModifiedDate)]);
  if (nvd?.status) facts.push(['NVD status', nvd.status]);
  if (kev?.dateAdded) facts.push(['Added to CISA KEV', formatDate(kev.dateAdded)]);
  if (kev?.dueDate) facts.push(['CISA due date', formatDate(kev.dueDate)]);

  const allProducts = nvd?.affectedProducts ?? [];
  const products = allProducts.slice(0, 20);
  const moreProducts = allProducts.length - products.length;
  const references = (nvd?.references ?? []).filter((r) => safeUrl(r?.url)).slice(0, 15);

  const summaryFacts = {
    id,
    vendor,
    product,
    name: kev?.vulnerabilityName,
    publishedDate: nvd?.publishedDate,
    kev,
    cvssScore: nvd?.cvssV3Score ?? nvd?.cvssV2Score ?? null,
    severity: nvd?.cvssV3Severity ?? nvd?.cvssV2Severity ?? null,
    epssScore: nvd?.epssScore ?? null,
    status: nvd?.status ?? null,
  };
  const summary = cveSummary(summaryFacts);
  const timeline = cveTimeline(summaryFacts);

  const inner = `
<p class="crumbs"><a href="/">WhatCyber</a> / <a href="${esc(kev ? KEV_HUB : CVE_HUB)}">${kev ? 'CISA KEV catalog' : 'Vulnerabilities'}</a> / ${esc(id)}</p>
<h1>${esc(id)}${vendor || product ? `: ${esc([vendor, product].filter(Boolean).join(' '))}` : ''}</h1>
${kev?.vulnerabilityName ? `<p>${esc(kev.vulnerabilityName)}</p>` : ''}
<p>${tags.join(' ')}</p>
<p>${esc(summary)}</p>
${description ? `<h2>Description</h2><p>${esc(description)}</p>` : ''}
${facts.length ? `<h2>Key facts</h2><dl>${facts.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join('')}</dl>` : ''}
${nvd?.cvssVector && parseVector(nvd.cvssVector) ? `<p><a href="${esc(`${cvssPath('3-1')}?vector=${encodeURIComponent(nvd.cvssVector)}`)}">Recalculate this score in the CVSS calculator</a></p>` : ''}
${kev?.requiredAction ? `<h2>Required action</h2><p>${esc(plain(kev.requiredAction))}</p>` : ''}
${kev?.notes ? `<p>${esc(plain(kev.notes))}</p>` : ''}
${timeline.length ? `<h2>Timeline</h2><ul>${timeline.map((e) => `<li>${esc(e.date)}: ${esc(e.label)}${e.note ? ` (${esc(e.note)})` : ''}</li>`).join('')}</ul>` : ''}
${nvd?.weaknesses?.length ? `<h2>Weaknesses (CWE)</h2><ul>${nvd.weaknesses.map((w) => `<li>${data.cweHubIds?.includes(String(w).toUpperCase()) ? `<a href="${esc(cweUrl(String(w)))}">${esc(w)}</a>` : esc(w)}</li>`).join('')}</ul>` : ''}
${products.length ? `<h2>Affected products</h2><ul>${products.map((p) => { const versions = (p.versions ?? []).filter((v) => v && v !== '-' && v !== '*').slice(0, 12); return `<li>${esc([p.vendor, p.product].filter(Boolean).join(' '))}${versions.length ? ` (versions: ${esc(versions.join(', '))})` : ''}</li>`; }).join('')}${moreProducts > 0 ? `<li>and ${moreProducts} more</li>` : ''}</ul>` : nvd?.vendors?.length ? `<h2>Affected vendors</h2><p>${esc(nvd.vendors.join(', '))}</p>` : ''}
${cveActorSections(id, data.actors ?? [])}
${references.length ? `<h2>References</h2><ul>${references.map((r) => `<li><a href="${esc(safeUrl(r.url))}" rel="nofollow noopener">${esc(r.url)}</a></li>`).join('')}</ul>` : ''}
<h2>Primary sources</h2>
<ul>${cveSources(id, Boolean(kev)).map((src) => `<li><a href="${esc(src.url)}" rel="noopener">${esc(src.name)}</a></li>`).join('')}</ul>
${glossaryLine('cve')}
<h2>More on WhatCyber</h2>
<ul>${(data.vendorHubs ?? []).map((v) => `<li><a href="${esc(vendorUrl(v.slug))}">${esc(v.name)} vulnerabilities</a></li>`).join('')}<li><a href="${esc(CVE_HUB)}">Latest CVEs</a></li><li><a href="${esc(KEV_HUB)}">CISA Known Exploited Vulnerabilities catalog</a></li><li><a href="${esc(ACTORS_HUB)}">Threat actor profiles</a></li></ul>`;

  return shell(id, inner);
}

// ---------------------------------------------------------------------------------------------
// Threat actor detail

export interface ActorBodyData {
  id: string;
  slug: string | null;
  name: string;
  aliases: string[] | null;
  description: string | null;
  /** From MITRE ATT&CK and our news links (WHA-20); all optional so the page works without them. */
  attackId?: string | null;
  techniques?: { attackId: string; name: string; tactics: string[]; isSubtechnique: boolean }[];
  software?: { name: string; type: string }[];
  cves?: { cveId: string; source: string; confidence: string; inKev: boolean; cvssScore: number | null }[];
  articles?: { title: string; source: string; publishedAt: unknown }[];
  /** The reviewed written profile, when there is one. */
  profile?: (ActorProfile & { draft?: boolean }) | null;
}

export function renderActorBody(data: ActorBodyData): string {
  const aliases = (data.aliases ?? []).filter(Boolean);
  const description = plain(data.description ?? '');
  const techniques = data.techniques ?? [];
  const software = data.software ?? [];
  const cves = data.cves ?? [];
  const articles = data.articles ?? [];
  const profile = data.profile ?? null;
  const facts: ActorFacts = { name: data.name, attackId: data.attackId ?? null, aliases, techniques, software, cves };
  const summary = factsSummary(facts);
  const attackUrl = data.attackId ? `https://attack.mitre.org/groups/${data.attackId}/` : null;

  // Techniques grouped under the first tactic they belong to, in matrix order. Sub-techniques are left out.
  const byTactic = new Map<string, string[]>();
  for (const technique of techniques.filter((t) => !t.isSubtechnique)) {
    const tactic = [...technique.tactics].sort((a, b) => tacticRank(a) - tacticRank(b))[0] ?? 'other';
    byTactic.set(tactic, [...(byTactic.get(tactic) ?? []), technique.name]);
  }
  const tacticSections = [...byTactic.entries()].sort((a, b) => tacticRank(a[0]) - tacticRank(b[0]));

  const sources = [...(profile?.sources ?? [])];
  if (attackUrl && !sources.some((source) => source.url === attackUrl)) sources.push({ label: `MITRE ATT&CK: ${data.name}${data.attackId ? ` (${data.attackId})` : ''}`, url: attackUrl });

  const inner = `
<p class="crumbs"><a href="/">WhatCyber</a> / <a href="${esc(ACTORS_HUB)}">Threat actors</a> / ${esc(data.name)}</p>
<h1>${esc(data.name)}</h1>
${aliases.length ? `<p>Also known as: ${esc(aliases.join(', '))}</p>` : ''}
${profile ? `<h2>Overview</h2><p>${esc(profile.summary)}</p>
<dl><dt>Origin</dt><dd>${esc(profile.origin)}</dd><dt>Motivation</dt><dd>${esc(profile.motivation)}</dd><dt>Targets</dt><dd>${esc(profile.targets)}</dd></dl>` : summary || description ? `<h2>Overview</h2>${summary ? `<p>${esc(summary)}</p>` : ''}${description ? `<h3>From MITRE ATT&amp;CK</h3><p>${esc(description)}</p>` : ''}` : ''}
${cves.length ? `<h2>Exploited vulnerabilities (${cves.length})</h2>
<ul>${cves
    .slice(0, 15)
    .map(
      (c) =>
        `<li><a href="${esc(cveUrl(c.cveId))}">${esc(c.cveId)}</a>${c.inKev ? ' <span class="tag warn">CISA KEV</span>' : ''}${c.cvssScore != null ? ` CVSS ${c.cvssScore.toFixed(1)}` : ''} (${c.source === 'attack' ? 'reported by MITRE ATT&amp;CK' : c.source === 'advisory' ? `${c.confidence === 'high' ? 'reported' : 'possible link reported'} in a CISA advisory` : 'named alongside the actor in news'})</li>`,
    )
    .join('')}</ul>` : ''}
${tacticSections.length ? `<h2>Techniques (${techniques.length})</h2>
${tacticSections.map(([tactic, names]) => `<h3>${esc(tacticName(tactic))}</h3><p>${esc(names.join(', '))}</p>`).join('\n')}` : ''}
${software.length ? `<h2>Malware and tools (${software.length})</h2><ul>${software.map((s) => `<li>${esc(s.name)} (${esc(s.type)})</li>`).join('')}</ul>` : ''}
${articles.length ? `<h2>Recent news</h2><ul>${articles.map((a) => `<li>${esc(a.title)}, ${esc(a.source)}${a.publishedAt ? ` (${esc(formatDate(a.publishedAt))})` : ''}</li>`).join('')}</ul>` : ''}
${sources.length ? `<h2>Sources</h2><ul>${sources.map((source) => `<li><a href="${esc(source.url)}" rel="noopener">${esc(source.label)}</a></li>`).join('')}</ul>` : ''}
${glossaryLine('actor')}
<h2>More on WhatCyber</h2>
<ul><li><a href="${esc(ACTORS_HUB)}">All threat actor profiles</a></li><li><a href="${esc(KEV_HUB)}">CISA Known Exploited Vulnerabilities catalog</a></li><li><a href="${esc(CVE_HUB)}">Latest CVEs</a></li></ul>`;

  return shell(data.name, inner);
}

// ---------------------------------------------------------------------------------------------
// CISA KEV hub (WHA-17 hubs)

export interface KevHubData {
  page: number;
  totalPages: number;
  total: number;
  /** The vendors with the most KEV entries. */
  topVendors?: { vendor: string; count: number }[];
  entries: {
    cveId: string;
    vendorProject: string;
    product: string;
    vulnerabilityName: string;
    dateAdded: unknown;
    shortDescription: string;
    knownRansomwareCampaignUse: string | null;
  }[];
}

/** Numbered page links, the same pages the app's pager shows. */
function pager(basePath: string, page: number, totalPages: number, label: string): string {
  if (totalPages <= 1) return '';
  const href = (n: number) => (n > 1 ? `${basePath}?page=${n}` : basePath);
  const items = pageList(page, totalPages)
    .map((entry) =>
      entry === 'gap'
        ? '<span>&hellip;</span>'
        : entry === page
          ? `<strong aria-current="page">${entry}</strong>`
          : `<a href="${esc(href(entry))}">${entry}</a>`
    )
    .join(' ');
  const prev = page > 1 ? `<a href="${esc(href(page - 1))}" rel="prev">Previous</a> ` : '';
  const next = page < totalPages ? ` <a href="${esc(href(page + 1))}" rel="next">Next</a>` : '';
  return `<nav aria-label="${esc(label)}">${prev}${items}${next}</nav>`;
}

export function renderKevHubBody(data: KevHubData): string {
  const { page, totalPages, total, entries } = data;
  const inner = `
<p class="crumbs"><a href="/">WhatCyber</a> / CISA KEV catalog</p>
<h1>CISA Known Exploited Vulnerabilities (KEV) Catalog</h1>
${page === 1 ? `<p>${esc(KEV_ANSWER)}</p>` : ''}
<p>${total ? `${total.toLocaleString('en-US')} vulnerabilities in the catalog. ` : ''}Newest additions first${totalPages > 1 ? `, page ${page} of ${totalPages}` : ''}.</p>
<ul>${entries
    .map((e) => {
      const ransomware = e.knownRansomwareCampaignUse === 'Known' ? ' <span class="tag warn">Ransomware linked</span>' : '';
      const description = plain(e.shortDescription);
      return `<li><a href="${esc(cveUrl(e.cveId))}">${esc(e.cveId)}</a>: ${esc([e.vendorProject, e.product].filter(Boolean).join(' '))}${e.vulnerabilityName ? ` &ndash; ${esc(e.vulnerabilityName)}` : ''} (added ${esc(formatDate(e.dateAdded))})${ransomware}${description ? `<br>${esc(description.length > 220 ? description.slice(0, 217) + '...' : description)}` : ''}</li>`;
    })
    .join('')}</ul>
${pager(KEV_HUB, page, totalPages, 'KEV catalog pages')}
${page === 1 && data.topVendors?.length ? `<h2>Most affected vendors</h2><ul>${data.topVendors.map((v) => `<li>${esc(v.vendor)}: ${v.count} ${v.count === 1 ? 'entry' : 'entries'}</li>`).join('')}</ul>` : ''}
${page === 1 ? `<h2>Frequently asked questions</h2>\n${KEV_FAQ.map(({ question, answer }) => `<h3>${esc(question)}</h3><p>${esc(answer)}</p>`).join('\n')}` : ''}
${provenance('kev', page === 1 ? entries[0]?.dateAdded : undefined, 'Newest entry added')}
${glossaryLine('kev')}
<h2>More on WhatCyber</h2>
<ul><li><a href="/reports/kev">KEV monthly reports</a></li><li><a href="/reports/patch-tuesday">Patch Tuesday reports</a></li><li><a href="/feeds">RSS and JSON feeds</a></li><li><a href="/ransomware-groups">Ransomware groups</a></li><li><a href="${esc(CVE_HUB)}">Latest CVEs</a></li><li><a href="${esc(ACTORS_HUB)}">Threat actor profiles</a></li><li><a href="/threatfeed">Threat feed</a></li></ul>`;

  return shell('CISA KEV catalog', inner);
}

// ---------------------------------------------------------------------------------------------
// Threat actor directory (WHA-17 hubs)

export interface ActorsHubData {
  page: number;
  totalPages: number;
  total: number;
  /** The most recent update of any profile. */
  latest?: unknown;
  /** `snippet` is the short line built from the written profile or the actor's own data (WHA-20). */
  entries: { id: string; slug: string | null; name: string; aliases: string[] | null; description: string | null; snippet?: string | null }[];
}

export function renderActorsHubBody(data: ActorsHubData): string {
  const { page, totalPages, total, entries } = data;
  const inner = `
<p class="crumbs"><a href="/">WhatCyber</a> / Threat actors</p>
<h1>Threat Actor Directory</h1>
<p>${esc(HUB_ANSWERS.actors)}</p>
<p>${total ? `${total} profiles` : 'Profiles'}${totalPages > 1 ? `, page ${page} of ${totalPages}` : ''}, most recently updated first.</p>
<ul>${entries
    .map((a) => {
      const aliases = (a.aliases ?? []).filter(Boolean).slice(0, 4);
      // Our own snippet when there is one; MITRE's description only as a fallback.
      const fallback = plain(a.description ?? '');
      const description = a.snippet || (fallback.length > 220 ? fallback.slice(0, 217) + '...' : fallback);
      return `<li><a href="${esc(actorUrl(a))}">${esc(a.name)}</a>${aliases.length ? ` (also known as ${esc(aliases.join(', '))})` : ''}${description ? `<br>${esc(description)}` : ''}</li>`;
    })
    .join('')}</ul>
${pager(ACTORS_HUB, page, totalPages, 'Threat actor pages')}
${provenance('actors', data.latest, 'Most recent update')}
<h2>More on WhatCyber</h2>
<ul><li><a href="/ransomware-groups">Ransomware groups</a></li><li><a href="${esc(KEV_HUB)}">CISA Known Exploited Vulnerabilities catalog</a></li><li><a href="${esc(CVE_HUB)}">Latest CVEs</a></li><li><a href="/threatfeed">Threat feed</a></li></ul>`;

  return shell('Threat actors', inner);
}

// ---------------------------------------------------------------------------------------------
// Latest CVEs hub (WHA-17 hubs)

export interface CveHubData {
  total: number;
  entries: {
    id: string;
    publishedDate: unknown;
    severity: string | null;
    score: number | null;
    vendors: string[] | null;
  }[];
}

export function renderCveHubBody(data: CveHubData): string {
  const { total, entries } = data;
  const inner = `
<p class="crumbs"><a href="/">WhatCyber</a> / Vulnerabilities</p>
<h1>Latest CVEs</h1>
<p>${esc(HUB_ANSWERS.cve)}</p>
<p>${total ? `${total.toLocaleString('en-US')} CVEs tracked. ` : ''}Newest first.</p>
<ul>${entries
    .map((c) => {
      const vendors = (c.vendors ?? []).filter(Boolean).slice(0, 3);
      const bits = [
        c.severity ? `${c.severity}${c.score != null ? ` ${c.score}` : ''}` : '',
        vendors.join(', '),
        c.publishedDate ? `published ${formatDate(c.publishedDate)}` : '',
      ].filter(Boolean);
      return `<li><a href="${esc(cveUrl(c.id))}">${esc(c.id)}</a>${bits.length ? ` &ndash; ${esc(bits.join(' · '))}` : ''}</li>`;
    })
    .join('')}</ul>
${provenance('cve', entries[0]?.publishedDate, 'Newest CVE published')}
<h2>More on WhatCyber</h2>
<ul><li><a href="${esc(KEV_HUB)}">CISA Known Exploited Vulnerabilities catalog</a></li><li><a href="${esc(ACTORS_HUB)}">Threat actor profiles</a></li><li><a href="/threatfeed">Threat feed</a></li></ul>`;

  return shell('Latest CVEs', inner);
}

// ---------------------------------------------------------------------------------------------
// Vendor and CWE hubs (WHA-24)

const fmt = (n: number) => n.toLocaleString('en-US');

function severityLine(sev: SeverityCounts): string {
  const total = sev.CRITICAL + sev.HIGH + sev.MEDIUM + sev.LOW;
  if (!total) return '';
  return `Of the ${fmt(total)} with a CVSS v3 score, ${fmt(sev.CRITICAL)} are critical, ${fmt(sev.HIGH)} high, ${fmt(sev.MEDIUM)} medium and ${fmt(sev.LOW)} low.`;
}

function cveList(rows: HubCve[]): string {
  return `<ul>${rows
    .map((c) => {
      const bits = [c.severity ? `${c.severity}${c.score != null ? ` ${c.score}` : ''}` : '', c.publishedDate ? `published ${formatDate(c.publishedDate)}` : ''].filter(Boolean);
      return `<li><a href="${esc(cveUrl(c.id))}">${esc(c.id)}</a>${bits.length ? ` &ndash; ${esc(bits.join(' · '))}` : ''}</li>`;
    })
    .join('')}</ul>`;
}

function kevList(rows: HubKev[]): string {
  return `<ul>${rows
    .map((e) => {
      const ransomware = e.knownRansomwareCampaignUse === 'Known' ? ' <span class="tag warn">Ransomware linked</span>' : '';
      return `<li><a href="${esc(cveUrl(e.cveId))}">${esc(e.cveId)}</a>: ${esc([e.vendorProject, e.product].filter(Boolean).join(' '))} &ndash; ${esc(e.vulnerabilityName)} (added ${esc(formatDate(e.dateAdded))})${ransomware}</li>`;
    })
    .join('')}</ul>`;
}

function newsList(rows: HubNews[]): string {
  return `<ul>${rows
    .map((n) => `<li><a href="${esc(safeUrl(n.url) ?? '#')}" rel="nofollow noopener">${esc(n.title)}</a> &ndash; ${esc(n.source)}${n.publishedAt ? `, ${esc(formatDate(n.publishedAt))}` : ''}</li>`)
    .join('')}</ul>`;
}

const hubFooterLinks = `<h2>More on WhatCyber</h2>
<ul><li><a href="${esc(VENDORS_HUB)}">Vulnerabilities by vendor</a></li><li><a href="${esc(CWE_HUB)}">Vulnerabilities by weakness (CWE)</a></li><li><a href="${esc(KEV_HUB)}">CISA Known Exploited Vulnerabilities catalog</a></li><li><a href="${esc(CVE_HUB)}">Latest CVEs</a></li></ul>`;

export function renderVendorsIndexBody(rows: VendorIndexRow[]): string {
  const inner = `
<p class="crumbs"><a href="/">WhatCyber</a> / Vendors</p>
<h1>Vulnerabilities by vendor</h1>
<p>${esc(HUB_ANSWERS.vendors)}</p>
<p>The ${rows.length} vendors with the most CVEs, with how many of their vulnerabilities are in CISA's Known Exploited Vulnerabilities catalog.</p>
<ul>${rows
    .map((v) => `<li><a href="${esc(vendorUrl(v.slug))}">${esc(v.name)}</a>: ${fmt(v.cveCount)} CVEs${v.kevCount ? `, ${fmt(v.kevCount)} known exploited` : ''}</li>`)
    .join('')}</ul>
${provenance('vendors', rows[0]?.updatedAt, 'Rankings updated')}
${hubFooterLinks}`;
  return shell('Vulnerabilities by vendor', inner);
}

export function renderCweIndexBody(rows: CweIndexRow[]): string {
  const inner = `
<p class="crumbs"><a href="/">WhatCyber</a> / Weaknesses</p>
<h1>Common software weaknesses (CWE)</h1>
<p>${esc(HUB_ANSWERS.cwe)}</p>
<p>The ${rows.length} weaknesses behind the most CVEs.</p>
<ul>${rows
    .map((c) => `<li><a href="${esc(cweUrl(c.id))}">${esc(c.id)}${c.name ? `: ${esc(c.name)}` : ''}</a> &ndash; ${fmt(c.cveCount)} CVEs${c.kevCount ? `, ${fmt(c.kevCount)} known exploited` : ''}</li>`)
    .join('')}</ul>
${provenance('cwe', rows[0]?.updatedAt, 'Rankings updated')}
${hubFooterLinks}`;
  return shell('Common software weaknesses', inner);
}

export function renderVendorHubBody(hub: VendorHub): string {
  const sevLine = severityLine(hub.severity);
  const inner = `
<p class="crumbs"><a href="/">WhatCyber</a> / <a href="${esc(VENDORS_HUB)}">Vendors</a> / ${esc(hub.name)}</p>
<h1>${esc(hub.name)} vulnerabilities</h1>
<p>${esc(hub.name)} has ${fmt(hub.cveCount)} CVEs recorded in the National Vulnerability Database${hub.kevCount ? `, ${fmt(hub.kevCount)} of them in CISA's Known Exploited Vulnerabilities (KEV) catalog` : ''}. ${esc(sevLine)}</p>
<h2>Latest ${esc(hub.name)} CVEs</h2>
${cveList(hub.recent)}
${hub.kev.length ? `<h2>Known exploited ${esc(hub.name)} vulnerabilities</h2>\n${kevList(hub.kev)}` : ''}
${hub.products.length ? `<h2>${esc(hub.name)} products with known exploited vulnerabilities</h2><ul>${hub.products.map((pr) => `<li><a href="${esc(productUrl(hub.slug, pr.slug))}">${esc(pr.name)}</a>: ${fmt(pr.kevCount)} ${pr.kevCount === 1 ? 'entry' : 'entries'} in the KEV catalog</li>`).join('')}</ul>` : ''}
${hub.news.length ? `<h2>${esc(hub.name)} in the news</h2>\n${newsList(hub.news)}` : ''}
${hub.topWeaknesses.length ? `<h2>Most common weaknesses</h2><ul>${hub.topWeaknesses.map((w) => `<li><a href="${esc(cweUrl(w.id))}">${esc(w.id)}${w.name ? `: ${esc(w.name)}` : ''}</a> (${fmt(w.count)} CVEs)</li>`).join('')}</ul>` : ''}
${provenance('vendor', hub.recent[0]?.publishedDate, 'Newest CVE published')}
${hubFooterLinks}`;
  return shell(hub.name, inner);
}

export function renderCweHubBody(hub: CweHub): string {
  const sevLine = severityLine(hub.severity);
  const description = plain(hub.description ?? '');
  const inner = `
<p class="crumbs"><a href="/">WhatCyber</a> / <a href="${esc(CWE_HUB)}">Weaknesses</a> / ${esc(hub.id)}</p>
<h1>${esc(hub.id)}${hub.name ? `: ${esc(hub.name)}` : ''}</h1>
${hub.category ? `<p>Category: ${esc(hub.category)}</p>` : ''}
${description ? `<p>${esc(description)}</p>` : ''}
<p>${fmt(hub.cveCount)} CVEs have this weakness${hub.kevCount ? `, ${fmt(hub.kevCount)} of them in CISA's Known Exploited Vulnerabilities (KEV) catalog` : ''}. ${esc(sevLine)}</p>
<h2>Latest CVEs with ${esc(hub.id)}</h2>
${cveList(hub.recent)}
${hub.kev.length ? `<h2>Known exploited vulnerabilities with ${esc(hub.id)}</h2>\n${kevList(hub.kev)}` : ''}
${hub.topVendors.length ? `<h2>Most affected vendors</h2><ul>${hub.topVendors.map((v) => `<li>${v.slug ? `<a href="${esc(vendorUrl(v.slug))}">${esc(v.name)}</a>` : esc(v.name)}: ${fmt(v.count)} CVEs</li>`).join('')}</ul>` : ''}
${provenance('weakness', hub.recent[0]?.publishedDate, 'Newest CVE published')}
${hubFooterLinks}`;
  return shell(hub.id, inner);
}

export function renderProductHubBody(hub: ProductHub): string {
  const name = `${hub.vendorName} ${hub.productName}`;
  const inner = `
<p class="crumbs"><a href="/">WhatCyber</a> / <a href="${esc(VENDORS_HUB)}">Vendors</a> / ${hub.vendorHub ? `<a href="${esc(vendorUrl(hub.vendorHub.slug))}">${esc(hub.vendorHub.name)}</a>` : esc(hub.vendorName)} / ${esc(hub.productName)}</p>
<h1>${esc(name)} vulnerabilities</h1>
<p>CISA lists ${fmt(hub.kevCount)} ${esc(name)} ${hub.kevCount === 1 ? 'vulnerability' : 'vulnerabilities'} in its Known Exploited Vulnerabilities (KEV) catalog, which means attackers are exploiting ${hub.kevCount === 1 ? 'it' : 'them'} in the wild. The newest are listed first.</p>
<h2>Known exploited ${esc(name)} vulnerabilities</h2>
${kevList(hub.kev)}
<h2>Latest CVEs mentioning ${esc(name)}</h2>
${cveList(hub.recent)}
${hub.vendorHub ? `<p><a href="${esc(vendorUrl(hub.vendorHub.slug))}">All ${esc(hub.vendorHub.name)} vulnerabilities</a></p>` : ''}
${provenance('product', hub.kev[0]?.dateAdded, 'Newest KEV entry added')}
${hubFooterLinks}`;
  return shell(name, inner);
}

// ---------------------------------------------------------------------------------------------
// Threat feed (WHA-17)

export interface FeedArticle {
  title: string;
  summary: string | null;
  url: string;
  source: string;
  threatLevel: string | null;
  publishedAt: unknown;
}

/** Feed text arrives with HTML entities in it ("&amp;", "&#8217;"); turn them back into characters before escaping. */
function decodeEntities(value: string): string {
  const named: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
  return value.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (match, entity: string) => {
    if (entity[0] === '#') {
      const code = entity[1].toLowerCase() === 'x' ? parseInt(entity.slice(2), 16) : parseInt(entity.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : match;
    }
    return named[entity.toLowerCase()] ?? match;
  });
}

/** Some feeds put a licence line where the summary should be. */
const isBoilerplate = (text: string) => /^\(c\)\s|creative commons/i.test(text);

export function renderFeedBody(articles: FeedArticle[]): string {
  const sources = Array.from(new Set(articles.map((a) => decodeEntities(a.source)))).slice(0, 8);
  const inner = `
<p class="crumbs"><a href="/">WhatCyber</a> / Threat feed</p>
<h1>Latest Threat Intelligence</h1>
<p>${esc(HUB_ANSWERS.feed)}</p>
<ul>${articles
    .map((a) => {
      const link = safeUrl(a.url);
      const rawSummary = plain(decodeEntities(a.summary ?? ''));
      const summary = isBoilerplate(rawSummary) ? '' : rawSummary;
      const title = decodeEntities(a.title);
      const source = decodeEntities(a.source);
      const level = ['CRITICAL', 'HIGH'].includes(String(a.threatLevel).toUpperCase()) ? ` <span class="tag warn">${esc(String(a.threatLevel).toLowerCase())} threat</span>` : '';
      return `<li>${link ? `<a href="${esc(link)}" rel="nofollow noopener">${esc(title)}</a>` : esc(title)} &ndash; ${esc(source)}${formatDate(a.publishedAt) ? `, ${esc(formatDate(a.publishedAt))}` : ''}${level}${summary ? `<br>${esc(summary.length > 220 ? summary.slice(0, 217) + '...' : summary)}` : ''}</li>`;
    })
    .join('')}</ul>
<p class="crumbs">${formatDate(articles[0]?.publishedAt) ? `Newest story: ${esc(formatDate(articles[0]?.publishedAt))}. ` : ''}${sources.length ? `Publishers in this list: ${esc(sources.join(', '))}. ` : ''}Full list of sources: <a href="/sources">/sources</a>.</p>
<h2>More on WhatCyber</h2>
<ul><li><a href="${esc(KEV_HUB)}">CISA Known Exploited Vulnerabilities catalog</a></li><li><a href="${esc(CVE_HUB)}">Latest CVEs</a></li><li><a href="${esc(ACTORS_HUB)}">Threat actor profiles</a></li><li><a href="/blog">Blog</a></li></ul>`;

  return shell('Threat feed', inner);
}

// ---------------------------------------------------------------------------------------------
// CVSS calculator (WHA-29)

/**
 * One CVSS calculator address as readable HTML. Each version page leads with its own metrics and
 * examples and only points at the other version, so the pages do not repeat each other; the
 * overview is short and links to both.
 */
export function renderCvssToolBody(view: CvssView): string {
  const base4 = METRICS4.filter((m) => m.group === 'base');
  const metricList = (metric: { name: string; key: string; question: string; values: { code: string; label: string; description: string }[] }, suffix = '') =>
    `<h3>${esc(metric.name)} (${esc(metric.key)})${suffix}</h3><p>${esc(metric.question)}</p><ul>${metric.values
      .map((value) => `<li>${esc(value.label)} (${esc(value.code)}): ${esc(value.description)}</li>`)
      .join('')}</ul>`;
  const link = (path: string, text: string) => `<a href="${esc(path)}">${esc(text)}</a>`;

  const examples4 = `<h2>CVSS 4.0 worked examples</h2>
<ul>${EXAMPLES_4.map((example) => {
    const score = calculate4(parseVector4(example.vector)!);
    return `<li>${esc(example.name)}. <a href="${esc(`${cvssPath('4-0')}?vector=${encodeURIComponent(example.vector)}`)}">${esc(example.vector)}</a> scores ${score.score.toFixed(1)} (${esc(score.severity)}).</li>`;
  }).join('')}</ul>`;
  const examples3 = `<h2>CVSS 3.1 worked examples</h2>
<ul>${EXAMPLES.map((example) => {
    const parsed = parseVector(example.vector)!;
    const score = calculate(parsed.metrics, parsed.version);
    return `<li><a href="${esc(cveUrl(example.cveId))}">${esc(example.cveId)}</a>: ${esc(example.name)}. <a href="${esc(`${cvssPath('3-1')}?vector=${encodeURIComponent(example.vector)}`)}">${esc(example.vector)}</a> scores ${score.base.toFixed(1)} (${esc(score.severity)}).</li>`;
  }).join('')}</ul>`;

  let versionBody: string;
  let crumb = 'CVSS calculator';
  if (view === '4-0') {
    crumb = `${link(CVSS_TOOL_PATH, 'CVSS calculator')} / CVSS 4.0`;
    versionBody = `<p>Choose a value for each metric and the calculator shows the score, the severity rating and the vector string. It needs JavaScript to calculate; the reference below works without it. Looking for the older version? Open the ${link(cvssPath('3-1'), 'CVSS 3.1 calculator')}.</p>
<h2>CVSS 4.0 base metrics</h2>
${base4.map((metric) => metricList(metric, metric.subgroup ? `, ${esc(metric.subgroup.toLowerCase())}` : '')).join('\n')}
<p>CVSS 4.0 also has a threat metric, Exploit Maturity (Attacked, Proof-of-Concept, Unreported), environmental metrics (three security requirements and a modified version of every base metric) and supplemental metrics (Safety, Automatable, Recovery, Value Density, Vulnerability Response Effort and Provider Urgency) that describe a flaw without changing its score.</p>
${examples4}`;
  } else if (view === '3-1') {
    crumb = `${link(CVSS_TOOL_PATH, 'CVSS calculator')} / CVSS 3.1`;
    versionBody = `<p>Choose a value for each metric and the calculator shows the score, the severity rating and the vector string; it can also load the vector of a published CVE. It needs JavaScript to calculate; the reference below works without it. Scoring a newer vector? Open the ${link(cvssPath('4-0'), 'CVSS 4.0 calculator')}.</p>
<h2>CVSS 3.1 base metrics</h2>
${METRICS.map((metric) => metricList(metric)).join('\n')}
${examples3}`;
  } else {
    versionBody = `<p>There is one calculator for each version of CVSS:</p>
<ul><li>${link(cvssPath('4-0'), 'CVSS 4.0 calculator')}: the current version, published by FIRST in November 2023. Eleven base metrics, a threat metric, environmental and supplemental metrics.</li><li>${link(cvssPath('3-1'), 'CVSS 3.1 calculator')}: the version the National Vulnerability Database uses for nearly every CVE. Eight base metrics, and a lookup that loads the vector of a published CVE.</li></ul>`;
  }

  const inner = `
<p class="crumbs"><a href="/">WhatCyber</a> / ${crumb}</p>
<h1>${esc(CVSS_VIEW_TEXT[view].h1)}</h1>
<p>${esc(CVSS_VIEW_TEXT[view].answer)}</p>
${versionBody}
<h2>Severity ratings</h2>
<p>Both versions use the same bands.</p>
<ul>${SEVERITY_RANGES.map((band) => `<li>${esc(band.severity)}: ${esc(band.range)}</li>`).join('')}</ul>
<h2>Frequently asked questions</h2>
${faqFor(view).map(({ question, answer }) => `<h3>${esc(question)}</h3><p>${esc(answer)}</p>`).join('\n')}
<p class="crumbs">Formulas: the <a href="https://www.first.org/cvss/v3.1/specification-document" rel="noopener">FIRST CVSS v3.1 specification</a>. CVSS v4.0: the <a href="https://www.first.org/cvss/v4.0/specification-document" rel="noopener">FIRST CVSS v4.0 specification</a> and its <a href="https://github.com/FIRSTdotorg/cvss-v4-calculator" rel="noopener">reference calculator</a> (BSD-2-Clause, FIRST.ORG, Inc. and Red Hat).</p>
<h2>More on WhatCyber</h2>
<ul><li><a href="${esc(KEV_HUB)}">CISA Known Exploited Vulnerabilities catalog</a></li><li><a href="${esc(CVE_HUB)}">Latest CVEs</a></li><li><a href="${esc(CWE_HUB)}">Vulnerabilities by weakness (CWE)</a></li><li><a href="${esc(VENDORS_HUB)}">Vulnerabilities by vendor</a></li></ul>`;

  return shell(CVSS_VIEW_TEXT[view].h1, inner);
}

/** The KEV exposure checker as readable HTML: what it does, the vendors with the most KEV entries and the FAQ. */
export function renderExposureToolBody(vendors: VendorIndexRow[]): string {
  const top = [...vendors].sort((a, b) => b.kevCount - a.kevCount).filter((v) => v.kevCount > 0).slice(0, 20);
  const inner = `
<p class="crumbs"><a href="/">WhatCyber</a> / KEV exposure checker</p>
<h1>KEV exposure checker</h1>
<p>${esc(EXPOSURE_ANSWER)}</p>
<p>Search for a vendor or product, add it to your list, and the checker lists the matching KEV entries with the CISA due date, the date added, ransomware use, and the CVSS and EPSS scores. The list is kept in the page address so you can share it, and the table exports to CSV. It needs JavaScript; the vendor pages below work without it.</p>
${top.length ? `<h2>Vendors with the most exploited vulnerabilities</h2>
<ul>${top.map((v) => `<li><a href="${esc(vendorUrl(v.slug))}">${esc(v.name)}</a>: ${v.kevCount} KEV entr${v.kevCount === 1 ? 'y' : 'ies'}</li>`).join('')}</ul>` : ''}
<h2>Frequently asked questions</h2>
${EXPOSURE_FAQ.map(({ question, answer }) => `<h3>${esc(question)}</h3><p>${esc(answer)}</p>`).join('\n')}
<p class="crumbs">Data: the <a href="https://www.cisa.gov/known-exploited-vulnerabilities-catalog" rel="noopener">CISA Known Exploited Vulnerabilities catalog</a>, with scores from the National Vulnerability Database and FIRST EPSS.</p>
<h2>More on WhatCyber</h2>
<ul><li><a href="${esc(KEV_HUB)}">CISA Known Exploited Vulnerabilities catalog</a></li><li><a href="${esc(VENDORS_HUB)}">Vulnerabilities by vendor</a></li><li><a href="${esc(CVE_HUB)}">Latest CVEs</a></li><li><a href="${esc(CVSS_TOOL_PATH)}">CVSS calculator</a></li></ul>`;
  return shell('KEV exposure checker', inner);
}

/** The CVE prioritiser as readable HTML: what it does, the tier rules and the FAQ. */
export function renderPrioritiseToolBody(): string {
  const inner = `
<p class="crumbs"><a href="/">WhatCyber</a> / CVE prioritiser</p>
<h1>CVE prioritiser</h1>
<p>${esc(PRIORITISE_ANSWER)}</p>
<p>Paste CVE IDs, one per line or inside any text such as a scanner export, and the tool places each one in a patch tier and orders the list. The IDs are kept in the page address so you can share the result, and the table exports to CSV. It needs JavaScript; the rules and answers below work without it.</p>
<h2>How the tiers are decided</h2>
<ol>${PRIORITISE_RULES.map((r) => `<li><strong>${esc(r.label)}</strong>: ${esc(r.rule)}</li>`).join('')}</ol>
<h2>Frequently asked questions</h2>
${PRIORITISE_FAQ.map(({ question, answer }) => `<h3>${esc(question)}</h3><p>${esc(answer)}</p>`).join('\n')}
<p class="crumbs">Data: the <a href="https://www.cisa.gov/known-exploited-vulnerabilities-catalog" rel="noopener">CISA Known Exploited Vulnerabilities catalog</a>, CVSS from the National Vulnerability Database and <a href="https://www.first.org/epss/" rel="noopener">FIRST EPSS</a>.</p>
<h2>More on WhatCyber</h2>
<ul><li><a href="${esc(KEV_HUB)}">CISA Known Exploited Vulnerabilities catalog</a></li><li><a href="/tools/kev-exposure-checker">KEV exposure checker</a></li><li><a href="${esc(CVE_HUB)}">Latest CVEs</a></li><li><a href="${esc(CVSS_TOOL_PATH)}">CVSS calculator</a></li><li><a href="/guides/prioritise-patching-kev-epss-cvss">Guide: prioritise patching with KEV, EPSS and CVSS</a></li></ul>`;
  return shell('CVE prioritiser', inner);
}

/** The ransomware groups hub as readable HTML: the groups with their families, the KEV ransomware numbers, the rule and the FAQ. */
export function renderRansomwareHubBody(hub: RansomwareHub): string {
  const row = (g: RansomwareGroupRow) => {
    const aliases = g.aliases.length ? ` (also known as ${esc(g.aliases.join(', '))})` : '';
    const link = g.slug || g.id ? `<a href="${esc(actorUrl(g))}">${esc(g.name)}</a>` : esc(g.name);
    const vulns = g.cveCount ? ` ${g.cveCount} linked ${g.cveCount === 1 ? 'vulnerability' : 'vulnerabilities'}${g.kevCount ? `, ${g.kevCount} in the CISA KEV catalog` : ''}.` : '';
    return `<li>${link}${aliases}<br>Ransomware families linked by MITRE ATT&amp;CK: ${esc(g.families.join(', '))}.${esc(vulns)}${g.snippet ? `<br>${esc(g.snippet)}` : ''}</li>`;
  };
  const { kev } = hub;
  const inner = `
<p class="crumbs"><a href="/">WhatCyber</a> / Ransomware groups</p>
<h1>Ransomware groups</h1>
<p>${esc(RANSOMWARE_ANSWER)}</p>
<h2>Ransomware in the CISA KEV catalog</h2>
<p>${kev.known.toLocaleString('en-US')} of the ${kev.total.toLocaleString('en-US')} entries in the <a href="${esc(KEV_HUB)}">CISA Known Exploited Vulnerabilities catalog</a> are marked as used in ransomware campaigns.${kev.topVendors.length ? ` The vendors with the most such entries: ${kev.topVendors.map((v) => `${esc(v.vendor)} (${v.count})`).join(', ')}.` : ''}</p>
<h2>Ransomware groups (${hub.groups.length})</h2>
<ul>${hub.groups.map(row).join('')}</ul>
${hub.stateLinked.length ? `<h2>State-linked groups that have used ransomware (${hub.stateLinked.length})</h2><ul>${hub.stateLinked.map(row).join('')}</ul>` : ''}
<h2>How a group gets on this list</h2>
<p>${esc(RANSOMWARE_RULE)}</p>
<h2>Frequently asked questions</h2>
${RANSOMWARE_FAQ.map(({ question, answer }) => `<h3>${esc(question)}</h3><p>${esc(answer)}</p>`).join('\n')}
${provenance('actors', hub.latest, 'Most recent update')}
<h2>More on WhatCyber</h2>
<ul><li><a href="${esc(ACTORS_HUB)}">All threat actor profiles</a></li><li><a href="${esc(KEV_HUB)}">CISA Known Exploited Vulnerabilities catalog</a></li><li><a href="/tools/kev-exposure-checker">KEV exposure checker</a></li><li><a href="/tools/cve-prioritiser">CVE prioritiser</a></li></ul>`;
  return shell('Ransomware groups', inner);
}

/** A monthly CISA KEV report as readable HTML: the findings, the three charts, the table of entries and the method. */
export function renderKevReportBody(report: KevReport): string {
  const charts = kevReportCharts(report);
  const prev = shiftMonth(report.month, -1);
  const next = shiftMonth(report.month, 1);
  const hasPrev = prev >= KEV_REPORT_FIRST_MONTH;
  const lastMonth = lastCompleteMonth(new Date());
  const hasNext = next <= lastMonth;
  const days = (n: number | null) => (n === null ? '' : String(n));
  const rows = report.entries
    .map(
      (e) =>
        `<tr><td><a href="${esc(cveUrl(e.cveId))}">${esc(e.cveId)}</a></td><td>${esc(e.vendor)}</td><td>${esc(e.product)}</td><td>${esc(e.dateAdded)}</td><td>${esc(e.dueDate ?? '')}</td><td>${e.ransomware ? 'Known' : 'Unknown'}</td><td>${e.cvssScore !== null ? e.cvssScore.toFixed(1) : ''}</td><td>${days(e.daysToKev)}</td></tr>`,
    )
    .join('');
  const inner = `
<p class="crumbs"><a href="/">WhatCyber</a> / <a href="${esc(KEV_REPORT_PATH)}">KEV reports</a> / ${esc(report.label)}</p>
<h1>CISA KEV report: ${esc(report.label)}</h1>
<p>${esc(report.findings[0])}</p>
<h2>Key findings</h2>
<ul>${report.findings.map((f) => `<li>${esc(f)}</li>`).join('')}</ul>
<h2>Vulnerabilities added each month</h2>
<figure>${charts.monthly}<figcaption>Vulnerabilities added to the CISA KEV catalog in each of the 12 months to ${esc(report.label)}. ${esc(report.label)} is highlighted.</figcaption></figure>
<table><thead><tr><th>Month</th><th>Added</th><th>Marked as used in ransomware</th></tr></thead><tbody>${report.series.map((s) => `<tr><td>${esc(monthLabel(s.month))}</td><td>${s.count}</td><td>${s.ransomware}</td></tr>`).join('')}</tbody></table>
${charts.vendors ? `<h2>Vendors with the most additions</h2>
<figure>${charts.vendors}<figcaption>Vendors with the most KEV additions in ${esc(report.label)}.</figcaption></figure>
<ul>${report.vendors.map((v) => `<li>${esc(v.vendor)}: ${v.count}${v.products.length ? ` (${esc(v.products.join(', '))})` : ''}</li>`).join('')}</ul>` : ''}
${report.newVendors.length ? `<p>Vendors listed for the first time this month: ${esc(report.newVendors.join(', '))}.</p>` : ''}
${charts.timing ? `<h2>How long each vulnerability had been public</h2>
<figure>${charts.timing}<figcaption>Days from NVD publication to KEV listing. The median was ${report.timing.median !== null ? esc(Math.round(report.timing.median)) : 'not available'} days.</figcaption></figure>` : ''}
<h2>Ransomware</h2>
<p>${report.ransomware.count} of the ${report.total} additions in ${esc(report.label)} ${report.ransomware.count === 1 ? 'is' : 'are'} currently marked as used in ransomware campaigns. Across the whole catalog, ${report.ransomware.catalogKnown.toLocaleString('en-US')} of ${report.ransomware.catalogTotal.toLocaleString('en-US')} entries carry that mark. See the <a href="/ransomware-groups">ransomware groups</a> page for the groups behind them.</p>
${report.ransomware.entries.length ? `<ul>${report.ransomware.entries.map((e) => `<li><a href="${esc(cveUrl(e.cveId))}">${esc(e.cveId)}</a>: ${esc(e.vendor)} ${esc(e.product)}</li>`).join('')}</ul>` : ''}
<h2>Severity and deadlines</h2>
<p>CVSS v3: ${report.severity.critical} critical (9.0 or higher), ${report.severity.high} high, ${report.severity.medium} medium, ${report.severity.low} low and ${report.severity.unscored} unscored.${report.severity.epssMedian !== null ? ` The median EPSS score was ${(report.severity.epssMedian * 100).toFixed(1)}%, and ${report.severity.epssHigh} entries had an EPSS of 10% or more.` : ''}${report.deadline.median !== null ? ` CISA gave a median of ${Math.round(report.deadline.median)} days to fix each one, and ${report.deadline.short} had a deadline of ${SHORT_DEADLINE_DAYS} days or less.` : ''}</p>
<h2>All ${report.total} additions</h2>
<table><thead><tr><th>CVE</th><th>Vendor</th><th>Product</th><th>Added</th><th>CISA due date</th><th>Ransomware use</th><th>CVSS v3</th><th>Days to KEV</th></tr></thead><tbody>${rows}</tbody></table>
<h2>Method</h2>
${KEV_REPORT_METHOD.map((p) => `<p>${esc(p)}</p>`).join('')}
<h2>How to cite this report</h2>
<p>${esc(kevReportCitation(report))}</p>
<p>${hasPrev ? `<a href="${esc(reportPath(prev))}">Previous: ${esc(monthLabel(prev))}</a>` : ''}${hasPrev && hasNext ? ' &middot; ' : ''}${hasNext ? `<a href="${esc(reportPath(next))}">Next: ${esc(monthLabel(next))}</a>` : ''}</p>
<h2>More on WhatCyber</h2>
<ul><li><a href="${esc(KEV_HUB)}">CISA Known Exploited Vulnerabilities catalog</a></li><li><a href="/ransomware-groups">Ransomware groups</a></li><li><a href="/tools/kev-exposure-checker">KEV exposure checker</a></li><li><a href="/tools/cve-prioritiser">CVE prioritiser</a></li></ul>`;
  return shell(`CISA KEV report: ${report.label}`, inner);
}

/** The index of monthly KEV reports. */
export function renderKevReportIndexBody(rows: KevReportIndexRow[]): string {
  const inner = `
<p class="crumbs"><a href="/">WhatCyber</a> / KEV reports</p>
<h1>CISA KEV monthly reports</h1>
<p>${esc(KEV_REPORTS_ANSWER)}</p>
<h2>Reports</h2>
<ul>${rows
    .map(
      (r) =>
        `<li><a href="${esc(reportPath(r.month))}">CISA KEV report: ${esc(r.label)}</a>: ${r.total} added, ${r.ransomware} marked as used in ransomware${r.medianDays !== null ? `, median ${Math.round(r.medianDays)} days from CVE publication to listing` : ''}.</li>`,
    )
    .join('')}</ul>
<h2>Method</h2>
${KEV_REPORT_METHOD.map((p) => `<p>${esc(p)}</p>`).join('')}
<h2>More on WhatCyber</h2>
<ul><li><a href="${esc(KEV_HUB)}">CISA Known Exploited Vulnerabilities catalog</a></li><li><a href="/ransomware-groups">Ransomware groups</a></li><li><a href="/tools/kev-exposure-checker">KEV exposure checker</a></li><li><a href="/reports/patch-tuesday">Patch Tuesday reports</a></li></ul>`;
  return shell('CISA KEV monthly reports', inner);
}

// ---------------------------------------------------------------------------------------------
// Glossary (WHA-25)

export function renderGlossaryIndexBody(): string {
  const inner = `
<p class="crumbs"><a href="/">WhatCyber</a> / Glossary</p>
<h1>Cybersecurity glossary</h1>
<p>${esc(GLOSSARY_INTRO)}</p>
${GLOSSARY_TOPICS.map((topic) => `<h2>${esc(topic)}</h2><ul>${GLOSSARY.filter((t) => t.topic === topic)
    .map((t) => `<li><a href="${esc(termPath(t.slug))}">${esc(termHeading(t))}</a>: ${esc(t.definition)}</li>`)
    .join('')}</ul>`).join('')}`;
  return shell('Cybersecurity glossary', inner);
}

export function renderGlossaryTermBody(term: GlossaryTerm): string {
  const inner = `
<p class="crumbs"><a href="/">WhatCyber</a> / <a href="${esc(GLOSSARY_PATH)}">Glossary</a> / ${esc(term.term)}</p>
<h1>${esc(termHeading(term))}</h1>
<p class="lede">${esc(term.definition)}</p>
<h2>Why it matters</h2>
<p>${esc(term.why)}</p>
${term.details.map((p) => `<p>${esc(p)}</p>`).join('')}
<h2>See it on WhatCyber</h2>
<ul>${term.links.map((l) => `<li><a href="${esc(l.href)}">${esc(l.label)}</a></li>`).join('')}</ul>
<h2>Related terms</h2>
<ul>${term.related.map((slug) => `<li><a href="${esc(termPath(slug))}">${esc(findTerm(slug)?.term)}</a></li>`).join('')}</ul>`;
  return shell(termHeading(term), inner);
}

// ---------------------------------------------------------------------------------------------
// Patch Tuesday reports (WHA-27)

const patchRows = (rows: PatchTuesdayRow[]) =>
  `<table><thead><tr><th>CVE</th><th>Title</th><th>Severity</th><th>CVSS</th><th>CISA KEV</th><th>EPSS</th></tr></thead><tbody>${rows
    .map(
      (r) =>
        `<tr><td><a href="${esc(cveUrl(r.cve))}">${esc(r.cve)}</a></td><td>${esc(r.title)}</td><td>${esc(r.severity ?? 'Not stated')}</td><td>${r.cvss ?? '-'}</td><td>${r.inKev ? `Listed${r.kevAdded ? ` ${esc(patchDay(r.kevAdded))}` : ''}` : 'Not listed'}</td><td>${esc(pct(r.epss))}</td></tr>`,
    )
    .join('')}</tbody></table>`;

export function renderPatchTuesdayIndexBody(rows: PatchTuesdayIndexRow[]): string {
  const inner = `
<p class="crumbs"><a href="/">WhatCyber</a> / Patch Tuesday reports</p>
<h1>Patch Tuesday reports</h1>
<p>${esc(PATCH_TUESDAY_ANSWER)}</p>
<h2>Reports</h2>
${rows.length ? `<ul>${rows
    .map(
      (r) =>
        `<li><a href="${esc(patchTuesdayReportPath(r.month))}">Patch Tuesday report: ${esc(r.label)}</a>: ${r.total.toLocaleString('en-US')} CVEs (${r.microsoft.toLocaleString('en-US')} Microsoft products, ${r.azureLinux.toLocaleString('en-US')} Azure Linux), ${r.exploitedCount} flagged as exploited.</li>`,
    )
    .join('')}</ul>` : '<p>The first report appears after the next Patch Tuesday.</p>'}
<h2>Method</h2>
${PATCH_TUESDAY_METHOD.map((p) => `<p>${esc(p)}</p>`).join('')}
<h2>More on WhatCyber</h2>
<ul><li><a href="${esc(KEV_HUB)}">CISA Known Exploited Vulnerabilities catalog</a></li><li><a href="/reports/kev">CISA KEV monthly reports</a></li><li><a href="/tools/cve-prioritiser">CVE prioritiser</a></li><li><a href="/guides/prioritise-patching-kev-epss-cvss">Guide: prioritise patching with KEV, EPSS and CVSS</a></li></ul>`;
  return shell('Patch Tuesday reports', inner);
}

export function renderPatchTuesdayBody(report: PatchTuesdayReport): string {
  const s = report.severity;
  const inner = `
<p class="crumbs"><a href="/">WhatCyber</a> / <a href="/reports/patch-tuesday">Patch Tuesday reports</a> / ${esc(report.label)}</p>
<h1>Patch Tuesday report: ${esc(report.label)}</h1>
<p class="lede">${esc(patchTuesdayAnswer(report))}</p>
<p class="crumbs">Release date ${esc(patchDay(report.releaseDate))}. Snapshot built ${esc(patchDay(report.generatedAt.slice(0, 10)))}.</p>
<h2>What was fixed</h2>
<table><thead><tr><th>Count</th><th>CVEs</th></tr></thead><tbody>
<tr><td>All CVEs first released on ${esc(patchDay(report.releaseDate))}</td><td>${report.total.toLocaleString('en-US')}</td></tr>
<tr><td>Microsoft products</td><td>${report.microsoft.toLocaleString('en-US')}</td></tr>
<tr><td>Azure Linux (tagged Mariner)</td><td>${report.azureLinux.toLocaleString('en-US')}</td></tr>
<tr><td>Flagged exploited by Microsoft</td><td>${report.exploitedCount}</td></tr>
<tr><td>Publicly disclosed</td><td>${report.disclosedCount}</td></tr>
<tr><td>In the CISA KEV catalog</td><td>${report.kevCount}</td></tr>
</tbody></table>
<h2>Severity of the Microsoft-product CVEs</h2>
<table><thead><tr><th>Severity</th><th>CVEs</th></tr></thead><tbody><tr><td>Critical</td><td>${s.critical.toLocaleString('en-US')}</td></tr><tr><td>Important</td><td>${s.important.toLocaleString('en-US')}</td></tr><tr><td>Moderate</td><td>${s.moderate.toLocaleString('en-US')}</td></tr><tr><td>Low</td><td>${s.low.toLocaleString('en-US')}</td></tr>${s.unrated ? `<tr><td>Not rated</td><td>${s.unrated.toLocaleString('en-US')}</td></tr>` : ''}</tbody></table>
<h2>Impact type</h2>
<table><thead><tr><th>Impact</th><th>CVEs</th></tr></thead><tbody>${report.impacts.map((i) => `<tr><td>${esc(i.label)}</td><td>${i.count.toLocaleString('en-US')}</td></tr>`).join('')}</tbody></table>
${report.exploited.length ? `<h2>Flagged as exploited</h2>${patchRows(report.exploited)}` : '<h2>Flagged as exploited</h2><p>Microsoft has flagged none of this month\'s CVEs as exploited.</p>'}
${report.disclosed.length ? `<h2>Publicly disclosed</h2>${patchRows(report.disclosed)}` : ''}
<h2>Highest EPSS</h2>
<p>${report.epss10} of the ${report.epssKnown.toLocaleString('en-US')} Microsoft-product CVEs with an EPSS score have an EPSS of 10% or more. The highest, excluding those already flagged as exploited:</p>
${patchRows(report.topEpss)}
<h2>Frequently asked questions</h2>
${patchTuesdayFaq(report).map(({ question, answer }) => `<h3>${esc(question)}</h3><p>${esc(answer)}</p>`).join('\n')}
<h2>Method</h2>
${PATCH_TUESDAY_METHOD.map((p) => `<p>${esc(p)}</p>`).join('')}
<p class="crumbs">Cite as: ${esc(patchTuesdayCitation(report))}</p>
<h2>More on WhatCyber</h2>
<ul><li><a href="/reports/patch-tuesday">All Patch Tuesday reports</a></li><li><a href="${esc(KEV_HUB)}">CISA Known Exploited Vulnerabilities catalog</a></li><li><a href="/reports/kev">CISA KEV monthly reports</a></li><li><a href="/tools/cve-prioritiser">CVE prioritiser</a></li></ul>`;
  return shell(`Patch Tuesday report: ${report.label}`, inner);
}

// ---------------------------------------------------------------------------------------------
// Guides (WHA-26)

export function renderGuidesIndexBody(): string {
  const inner = `
<p class="crumbs"><a href="/">WhatCyber</a> / Guides</p>
<h1>Guides</h1>
<p>${esc(GUIDES_INTRO)}</p>
<ul>${GUIDES.map((g) => `<li><a href="${esc(guidePath(g.slug))}">${esc(g.title)}</a>: ${esc(g.description)}</li>`).join('')}</ul>`;
  return shell('Guides', inner);
}

/** A guide: the same Markdown the app renders, with its byline. The Markdown carries the h1. */
export function renderGuideBody(guide: Guide): string {
  const byline = `<p class="crumbs">By <a href="${esc(authorPath(GUIDE_AUTHOR.slug))}">${esc(GUIDE_AUTHOR.name)}</a>, ${esc(GUIDE_AUTHOR.jobTitle)}. Published ${esc(formatDay(guide.published))}${guide.updated !== guide.published ? `, updated ${esc(formatDay(guide.updated))}` : ''}.</p>`;
  const others = GUIDES.filter((g) => g.slug !== guide.slug);
  const inner = `
<p class="crumbs"><a href="/">WhatCyber</a> / <a href="${esc(GUIDES_PATH)}">Guides</a> / ${esc(guide.nav)}</p>
${markdownToHtml(guide.markdown).replace(/(<\/h1>)/, `$1${byline}`)}
<h2>About the author</h2>
<p>${esc(GUIDE_AUTHOR.bio)} <a href="${esc(authorPath(GUIDE_AUTHOR.slug))}">More about ${esc(GUIDE_AUTHOR.name)}</a>.</p>
${others.length ? `<h2>More guides</h2><ul>${others.map((g) => `<li><a href="${esc(guidePath(g.slug))}">${esc(g.title)}</a></li>`).join('')}</ul>` : ''}`;
  return shell(guide.title, inner);
}

// ---------------------------------------------------------------------------------------------
// Author page (WHA-27)

function profileLinks(): string {
  if (!GUIDE_AUTHOR.sameAs.length) return '';
  return `<p>Profiles: ${GUIDE_AUTHOR.sameAs.map((url) => `<a href="${esc(url)}" rel="me noopener">${esc(profileLabel(url))}</a>`).join(', ')}</p>`;
}

export function renderAuthorBody(): string {
  const inner = `
<p class="crumbs"><a href="/">WhatCyber</a> / ${esc(GUIDE_AUTHOR.name)}</p>
<h1>${esc(GUIDE_AUTHOR.name)}</h1>
<p class="lede">${esc(GUIDE_AUTHOR.jobTitle)}</p>
<p>${esc(GUIDE_AUTHOR.bio)}</p>
${profileLinks()}
<h2>Guides</h2>
<ul>${GUIDES.map((g) => `<li><a href="${esc(guidePath(g.slug))}">${esc(g.title)}</a>, published ${esc(formatDay(g.published))}</li>`).join('')}</ul>`;
  return shell(GUIDE_AUTHOR.name, inner);
}

// ---------------------------------------------------------------------------------------------
// Landing page (WHA-96)

const LANDING_SECTIONS = [
  {
    href: KEV_HUB,
    title: 'CISA Known Exploited Vulnerabilities',
    text: 'Every vulnerability in the CISA KEV catalog, with vendor, product, due date and ransomware use, so you can patch what attackers are already exploiting.',
  },
  {
    href: CVE_HUB,
    title: 'Latest CVEs',
    text: `Search ${CVE_TOTAL_LABEL} CVEs from the National Vulnerability Database with CVSS scores, affected products, weaknesses and references.`,
  },
  {
    href: ACTORS_HUB,
    title: 'Threat actor profiles',
    text: 'Profiles of 175+ threat groups built on MITRE ATT&CK, with aliases, targeted sectors, techniques and related news.',
  },
  {
    href: '/threatfeed',
    title: 'Threat feed',
    text: 'Cybersecurity news from trusted sources such as Bleeping Computer, Unit 42 and Dark Reading, aggregated in real time.',
  },
  {
    href: '/blog',
    title: 'Blog',
    text: 'Analysis and guides on vulnerabilities, threat intelligence and security operations.',
  },
];

/**
 * The landing page as plain HTML. It needs no data, so the build writes it into index.html, the
 * file Vercel serves for "/" (vite.config.ts). Same headline, sections and FAQ as the React page.
 */
export function renderLandingBody(): string {
  const inner = `
<h1>Threat intelligence for security teams</h1>
<p class="lede">Track exploited vulnerabilities from the CISA KEV catalog, ${CVE_TOTAL_LABEL} CVEs and threat actor profiles, with cybersecurity news from trusted sources, in one dashboard.</p>
<p><a href="/threatfeed">Open the threat feed</a> &middot; <a href="/register">Create a free account</a></p>
<h2>What you can track</h2>
<ul>${LANDING_SECTIONS.map((section) => `<li><a href="${esc(section.href)}">${esc(section.title)}</a>: ${esc(section.text)}</li>`).join('')}</ul>
<h2>Frequently asked questions</h2>
${LANDING_FAQ.map(({ question, answer }) => `<h3>${esc(question)}</h3><p>${esc(answer)}</p>`).join('\n')}`;

  return shell('WhatCyber', inner);
}

// The body block is wrapped in these markers so a shell that already carries one (index.html holds
// the landing copy) can be cleaned before it is reused for another page.
const BODY_START = '<!--ssr-body-->';
const BODY_END = '<!--/ssr-body-->';

/** Places the body block in front of the app's empty container. */
export function injectBody(html: string, body: string): string {
  return stripBody(html).replace(/<div id="root"><\/div>/, `${BODY_START}${body}${BODY_END}\n    <div id="root"></div>`);
}

/** Removes a body block written by injectBody, leaving the bare app shell. */
export function stripBody(html: string): string {
  const start = html.indexOf(BODY_START);
  const end = html.indexOf(BODY_END);
  if (start === -1 || end === -1 || end < start) return html;
  return html.slice(0, start) + html.slice(end + BODY_END.length).replace(/^\n\s*/, '');
}

/** The public feeds page as readable HTML (WHA-31): what each feed holds, the rules and the FAQ. */
export function renderFeedsBody(): string {
  const inner = `
<p class="crumbs"><a href="/">WhatCyber</a> / Feeds</p>
<h1>RSS and JSON feeds</h1>
<p>${esc(FEEDS_ANSWER)}</p>
<h2>Feeds</h2>
${FEED_DOCS.map((feed) => `<h3>${esc(feed.name)}</h3>
<p>${esc(feed.summary)}</p>
<ul><li>RSS: <a href="${esc(feedUrl(feed.slug, 'xml'))}">${esc(feedUrl(feed.slug, 'xml'))}</a></li><li>JSON Feed: <a href="${esc(feedUrl(feed.slug, 'json'))}">${esc(feedUrl(feed.slug, 'json'))}</a></li></ul>
<p>Fields in the JSON feed, under _whatcyber: ${esc(feed.fields.join(', '))}.</p>`).join('\n')}
<h2>Example JSON item</h2>
<pre>${esc(FEED_EXAMPLE_JSON)}</pre>
<h2>Rules for using the feeds</h2>
<ul>${FEEDS_RULES.map((rule) => `<li>${esc(rule)}</li>`).join('')}</ul>
<h2>Frequently asked questions</h2>
${FEEDS_FAQ.map(({ question, answer }) => `<h3>${esc(question)}</h3><p>${esc(answer)}</p>`).join('\n')}
<h2>More on WhatCyber</h2>
<ul><li><a href="${esc(KEV_HUB)}">CISA Known Exploited Vulnerabilities catalog</a></li><li><a href="/reports/kev">KEV monthly reports</a></li><li><a href="${esc(CVE_HUB)}">Latest CVEs</a></li><li><a href="/tools/cve-prioritiser">CVE prioritiser</a></li><li><a href="/guides/free-threat-intelligence-feeds">Guide: free threat intelligence feeds compared</a></li></ul>`;
  return shell('RSS and JSON feeds', inner);
}

// ---------------------------------------------------------------------------------------------
// Blog and the fixed pages (WHA-17)

export interface BlogListItem {
  slug: string;
  title: string;
  excerpt?: string | null;
  publishedAt?: string | null;
  authorName?: string | null;
  coverUrl?: string | null;
}

export interface BlogPostBodyData {
  title: string;
  coverUrl?: string | null;
  excerpt?: string | null;
  publishedAt?: string | null;
  authorName?: string | null;
  categories?: (string | null)[] | null;
  body?: PortableBlock[] | null;
}

const byline = (date: unknown, author?: string | null) =>
  [formatDate(date), author ? `by ${author}` : ''].filter(Boolean).join(', ');

function coverImage(url: string | null | undefined, alt: string, size: { width: number; height: number }) {
  if (!url) return '';
  return `<div class="cover"><img src="${esc(url)}" alt="${esc(alt)}" width="${size.width}" height="${size.height}" style="aspect-ratio:${size.width}/${size.height}" fetchpriority="high"></div>`;
}

export function renderBlogIndexBody(posts: BlogListItem[]): string {
  const inner = `
<p class="crumbs"><a href="/">WhatCyber</a> / Blog</p>
<h1>Latest Security Insights</h1>
<p>Expert analysis, industry news, and updates from the WhatCyber team.</p>
${posts.map((post) => `${coverImage(post.coverUrl, post.title, CARD_COVER)}<h2><a href="/blog/${esc(encodeURIComponent(post.slug))}">${esc(post.title)}</a></h2>
<p class="crumbs">${esc(byline(post.publishedAt, post.authorName))}</p>
${post.excerpt ? `<p>${esc(post.excerpt)}</p>` : ''}`).join('\n')}`;
  return shell('WhatCyber Blog', inner);
}

export function renderBlogPostBody(post: BlogPostBodyData): string {
  const categories = (post.categories ?? []).filter(Boolean);
  const inner = `
<p class="crumbs"><a href="/">WhatCyber</a> / <a href="/blog">Blog</a></p>
${categories.map((name) => `<span class="tag">${esc(name)}</span>`).join('')}
<h1>${esc(post.title)}</h1>
<p class="crumbs">${esc(byline(post.publishedAt, post.authorName))}</p>
${coverImage(post.coverUrl, post.title, POST_COVER)}
${portableTextToHtml(post.body)}`;
  return shell(post.title, inner);
}

function contentBlocks(blocks: ContentBlock[]): string {
  return blocks
    .map((block) => {
      if (block.type !== 'ul') return `<${block.type}>${esc(block.text)}</${block.type}>`;
      return `<ul>${block.items
        .map((item) => `<li>${esc(item.text)}${item.href ? `<a href="${esc(item.href)}">${esc(item.linkText)}</a>` : ''}</li>`)
        .join('')}</ul>`;
    })
    .join('\n');
}

function legalBody(title: string, blocks: ContentBlock[]): string {
  return shell(title, `
<p class="crumbs"><a href="/">WhatCyber</a> / ${esc(title)}</p>
<h1>${esc(title)}</h1>
${contentBlocks(blocks)}`);
}

export const renderPrivacyBody = () => legalBody('Privacy Policy', PRIVACY_BLOCKS);
export const renderTermsBody = () => legalBody('Terms of Service', TERMS_BLOCKS);

export function renderAboutBody(): string {
  const inner = `
<p class="crumbs"><a href="/">WhatCyber</a> / About</p>
<h1>About WhatCyber</h1>
<p>${esc(ABOUT.intro)}</p>
<h2>Our Story</h2>
${ABOUT.story.map((paragraph) => `<p>${esc(paragraph)}</p>`).join('\n')}
<h2>Our Mission</h2>
<p>${esc(ABOUT.mission)}</p>
<ul>${ABOUT.missionPoints.map((point) => `<li>${esc(point)}</li>`).join('')}</ul>
<h2>Our Values</h2>
${ABOUT.values.map((value) => `<h3>${esc(value.title)}</h3><p>${esc(value.description)}</p>`).join('\n')}
<h2>Our Curation &amp; Sources</h2>
<h3>${esc(ABOUT.curationTitle)}</h3>
<p>${esc(ABOUT.curation)}</p>
<p><a href="/sources">View All Sources</a></p>
<h2>${esc(ABOUT.methodTitle)}</h2>
<p>${esc(ABOUT.methodIntro)}</p>
<ul>${ABOUT.methodSources.map((source) => `<li><strong>${esc(source.name)}:</strong> ${esc(source.text)}</li>`).join('')}</ul>
<h3>How freshness is checked</h3>
<ul>${ABOUT.methodChecks.map((check) => `<li>${esc(check)}</li>`).join('')}</ul>
<h3>Corrections</h3>
<p>${esc(ABOUT.methodCorrections)}</p>
<h2>Who builds WhatCyber</h2>
<h3><a href="${esc(authorPath(GUIDE_AUTHOR.slug))}">${esc(GUIDE_AUTHOR.name)}</a></h3>
<p>${esc(ABOUT.team[0].role)}. ${esc(GUIDE_AUTHOR.bio)}</p>
${profileLinks()}`;
  return shell('About WhatCyber', inner);
}

export function renderContactBody(): string {
  const inner = `
<p class="crumbs"><a href="/">WhatCyber</a> / Contact</p>
<h1>Get in Touch</h1>
<p>${esc(CONTACT_INTRO)}</p>
<h2>Contact Information</h2>
<p>Email: <a href="mailto:contact@whatcyber.com">contact@whatcyber.com</a></p>
<h2>Follow Us</h2>
<ul><li><a href="https://www.linkedin.com/company/whatcyber/" rel="noopener">WhatCyber on LinkedIn</a></li><li><a href="https://x.com/WhatCyber_" rel="noopener">WhatCyber on X</a></li></ul>`;
  return shell('Contact WhatCyber', inner);
}

export function renderSourcesBody(sources: { name: string; url: string }[]): string {
  const inner = `
<p class="crumbs"><a href="/">WhatCyber</a> / Sources</p>
<h1>Our Cybersecurity Sources</h1>
<p>${esc(SOURCES_INTRO)}</p>
<ul>${sources
    .map((source) => {
      const url = safeUrl(source.url);
      return `<li>${url ? `<a href="${esc(url)}" rel="noopener nofollow">${esc(source.name)}</a>` : esc(source.name)}</li>`;
    })
    .join('')}</ul>`;
  return shell('Our Cybersecurity Sources', inner);
}

// ---------------------------------------------------------------------------------------------
// Developer docs (WHA-71)

const docsNav = (current: string) =>
  `<nav aria-label="Developer docs"><h2>Developer docs</h2><ul>${[...DOC_PAGES.map((p) => ({ path: p.path, nav: p.nav })), { path: REFERENCE_PATH, nav: 'API reference' }]
    .map((p) => (p.path === current ? `<li><strong>${esc(p.nav)}</strong></li>` : `<li><a href="${esc(p.path)}">${esc(p.nav)}</a></li>`))
    .join('')}</ul></nav>`;

/** A guide from docs/api/*.md: the same Markdown the app renders. */
export function renderDocBody(page: DocPage): string {
  const crumbs = page.slug === 'index' ? '' : `<p class="crumbs"><a href="/docs">Developers</a> / ${esc(page.nav)}</p>`;
  return shell(page.title, `${crumbs}\n${markdownToHtml(page.markdown)}\n${docsNav(page.path)}`);
}

/** The reference page: the interactive part needs JavaScript, so crawlers get the endpoint index. */
export function renderReferenceBody(): string {
  // Declared tags first, in their order, then any tag the spec forgot to declare.
  const tags = [...API_TAGS, ...[...new Set(ENDPOINTS.map((e) => e.tag))].filter((t) => !API_TAGS.some((d) => d.name === t)).map((name) => ({ name, description: '' }))];
  const sections = tags.map((tag) => {
    const rows = ENDPOINTS.filter((e) => e.tag === tag.name);
    if (!rows.length) return '';
    return `<h2>${esc(tag.name)}</h2>${tag.description ? `<p>${esc(tag.description)}</p>` : ''}<table><thead><tr><th>Endpoint</th><th>What it does</th></tr></thead><tbody>${rows
      .map((e) => `<tr><td><code>${esc(e.method)} ${esc(e.path)}</code></td><td>${esc(e.summary)}</td></tr>`)
      .join('')}</tbody></table>`;
  }).join('\n');
  const inner = `<p class="crumbs"><a href="/docs">Developers</a> / API reference</p>
<h1>WhatCyber API reference</h1>
<p>Every endpoint of the WhatCyber API at <code>https://api.whatcyber.com/v1</code>. The interactive reference, with parameters, response fields, errors and examples, needs JavaScript. The OpenAPI 3.1 document is at <a href="https://api.whatcyber.com/v1/openapi.json" rel="noopener">api.whatcyber.com/v1/openapi.json</a>.</p>
${sections}
${docsNav(REFERENCE_PATH)}`;
  return shell('WhatCyber API reference', inner);
}
