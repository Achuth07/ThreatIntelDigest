/**
 * Helpers for building page titles and meta descriptions from data.
 * Search results show roughly 60 characters of title and 155 of description.
 */

const BRAND_SUFFIX = ' | WhatCyber';
const TITLE_MAX = 70;

/**
 * Turns source text (e.g. a MITRE ATT&CK description with markdown links and
 * "(Citation: ...)" markers) into one plain-text snippet of at most `max`
 * characters, cut at a sentence or word boundary.
 */
export function plainSummary(text: string | null | undefined, max = 155): string {
  if (!text) return '';

  const clean = text
    .replace(/\(Citation:[^)]*\)/g, '')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/<[^>]+>/g, '')
    // some NVD descriptions arrive HTML-escaped; Helmet escapes again on output
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
    .replace(/\s+([.,;:])/g, '$1')
    .trim();

  if (clean.length <= max) return clean;

  const window = clean.slice(0, max - 1);
  const sentenceEnd = window.lastIndexOf('. ');
  if (sentenceEnd >= max * 0.6) return window.slice(0, sentenceEnd + 1);

  const wordEnd = window.lastIndexOf(' ');
  return `${window.slice(0, wordEnd > 0 ? wordEnd : window.length).replace(/[.,;:\s]+$/, '')}…`;
}

/** Returns the first candidate (without brand suffix) that fits, with the brand suffix added. */
export function fitTitle(candidates: string[], max = TITLE_MAX): string {
  for (const candidate of candidates) {
    const title = `${candidate}${BRAND_SUFFIX}`;
    if (title.length <= max) return title;
  }
  const last = candidates[candidates.length - 1];
  return `${last.slice(0, max - BRAND_SUFFIX.length - 1).trimEnd()}…${BRAND_SUFFIX}`;
}

/** Title and meta description for a threat actor profile page. */
export function actorSeo(group: { name: string; aliases?: string[] | null; description?: string | null }) {
  const aliases = (group.aliases ?? []).filter((alias) => alias && alias !== group.name);
  const knownAs = aliases.length ? ` (also known as ${aliases.slice(0, 3).join(', ')})` : '';

  return {
    title: fitTitle(
      aliases.length
        ? [
            `${group.name}: Threat Actor Profile, Aliases and Recent News`,
            `${group.name}: Threat Actor Profile and Aliases`,
            `${group.name}: Threat Actor Profile`,
          ]
        : [`${group.name}: Threat Actor Profile and Recent News`, `${group.name}: Threat Actor Profile`]
    ),
    // A written summary that already opens with the name is used as it is, so the name is not said twice.
    description:
      plainSummary(group.description?.toLowerCase().startsWith(group.name.toLowerCase()) ? group.description : `${group.name}${knownAs}: ${group.description ?? ''}`) ||
      `Threat actor profile for ${group.name}, with related news.`,
  };
}

// CISA names some flaws by their long CWE title. These are the usual shorter names, used only when the
// full one does not fit. Matched at the end of the name, so the longer wordings come first.
const SHORT_FLAWS: [RegExp, string][] = [
  [/Remote Code Execution$/i, 'RCE'],
  [/Deserialization of Untrusted Data$/i, 'Deserialization'],
  [/Missing Authentication for (a )?Critical Function$/i, 'Missing Authentication'],
  [/Authentication Bypass (Using an Alternate Path or Channel|by Spoofing)$/i, 'Authentication Bypass'],
  [/Cross-Site Scripting$/i, 'XSS'],
  [/Cross-Site Request Forgery$/i, 'CSRF'],
  [/Server[- ]Side Request Forgery$/i, 'SSRF'],
  [/Improper Restriction of XML External Entity Reference$/i, 'XXE'],
  [/Unrestricted Upload of File( with Dangerous Type)?$/i, 'File Upload'],
  [/Use of Hard-Coded Credentials$/i, 'Hard-Coded Credentials'],
  [/Improper Restriction of Operations within the Bounds of a Memory Buffer$/i, 'Memory Corruption'],
  [/Integer Overflow or Wraparound$/i, 'Integer Overflow'],
  [/Authorization Bypass Through User-Controlled Key$/i, 'Authorization Bypass'],
  [/Improper Verification of Cryptographic Signature$/i, 'Signature Verification Flaw'],
  [/Improper Neutralization of Input During Web Page Generation$/i, 'XSS'],
  [/Improper Neutralization of Special Elements Used in a Template Engine$/i, 'Template Injection'],
  [/Improper Check for Unusual or Exceptional Conditions$/i, 'Improper Condition Check'],
  [/Exposure of Sensitive Information to an Unauthorized Actor$/i, 'Information Disclosure'],
  [/Insertion of Sensitive Information Into Log File$/i, 'Information Disclosure'],
  [/Unchecked Return Value to NULL Pointer Dereference$/i, 'NULL Pointer Dereference'],
  [/Incorrect Use of Privileged APIs$/i, 'Privileged API Misuse'],
  [/Improper Neutralization of Null Byte or NUL Character$/i, 'Null Byte Injection'],
  [/Path Transversal$/i, 'Path Traversal'],
];

// Flaw names recognised at the end of a CISA name, so a long component name in front can be left out:
// "Microsoft Windows Common Log File System Driver Privilege Escalation".
const FLAW_AT_END =
  /\b((?:(?:Stack|Heap)(?:-Based)? |Classic )?Buffer Overflow|Privilege Escalation|(?:Arbitrary |Remote )?(?:Code|Command) Execution|(?:OS )?Command Injection|(?:Code|SQL|Template) Injection|Out-of-Bounds (?:Read|Write)|Use-After-Free|Type Confusion|Memory Corruption|Denial-of-Service|(?:Authentication|Authorization|Security Feature|Sandbox) Bypass|(?:Path|Directory) Traversal|Information Disclosure|Improper (?:Input Validation|Privilege Management|Access Control|Authentication|Authorization)|Insufficient Access Control|Race Condition|Integer (?:Over|Under)flow|Uncontrolled Search Path(?: Element)?|Embedded Malicious Code|Protection Mechanism Failure|NULL Pointer Dereference|Missing Authorization|Spoofing|Deserialization|Missing Authentication)$/i;

const shortenFlaw = (text: string) => {
  const match = SHORT_FLAWS.find(([pattern]) => pattern.test(text));
  return match ? text.replace(match[0], match[1]) : text;
};

const withoutBrackets = (text: string) => text.replace(/\s*\([^)]*\)/g, '').trim();

/** "UnrealIRCd UnrealIRCd" and "TYPO3 TYPO3 CMS" name the vendor once. */
const withoutRepeat = (text: string) => text.replace(/^(\S.*?)\s+\1(?=[\s/]|$)/i, '$1');

/**
 * Titles for a KEV entry, best first, from CISA's name for it ("Apache Log4j2 Remote Code Execution
 * Vulnerability"). The product and the flaw are what people search for, so the brand goes before they do.
 */
function kevTitle(cveID: string, vulnerabilityName: string, vendor: string, subject: string): string | null {
  const firstFit = (texts: string[]) => {
    const titles = texts.map((text) => `${cveID}: ${text}`);
    return [...titles.map((t) => `${t}${BRAND_SUFFIX}`), ...titles].find((t) => t.length <= TITLE_MAX) ?? null;
  };

  const name = withoutRepeat(vulnerabilityName.trim().replace(/\s+Vulnerab\w*$/i, ''));
  if (!name) return null;

  const plain = withoutBrackets(name);
  // "Oracle JRE Unspecified Vulnerability": CISA gives no flaw type.
  if (/\sUnspecified$/i.test(name)) {
    return firstFit([name, plain].map((n) => n.replace(/\s+Unspecified$/i, ' Vulnerability')));
  }

  const short = shortenFlaw(plain);
  const full = firstFit([`${name} Vulnerability`, name, plain, short]);
  if (full) return full;

  const product = withoutBrackets(subject);
  const flaw =
    SHORT_FLAWS.find(([pattern]) => pattern.test(plain))?.[1] ??
    plain.match(FLAW_AT_END)?.[1] ??
    (plain.toLowerCase().startsWith(`${product.toLowerCase()} `) ? plain.slice(product.length).trim() : null);
  return flaw ? firstFit([`${product} ${flaw}`]) ?? firstFit([`${vendor} ${flaw}`]) : null;
}

/** Title and meta description for a CVE detail page. */
export function cveSeo(cve: {
  cveID: string;
  vendor?: string | null;
  product?: string | null;
  /** CISA's name for the entry, which carries the flaw type. Only KEV CVEs have one. */
  vulnerabilityName?: string | null;
  isKev: boolean;
  description?: string | null;
}) {
  const vendor = cve.vendor && cve.vendor !== 'Unknown Vendor' ? cve.vendor : '';
  const product = cve.product ?? '';
  const subject = withoutRepeat([vendor, product].filter(Boolean).join(' '));
  const fromCisa = cve.isKev && cve.vulnerabilityName ? kevTitle(cve.cveID, cve.vulnerabilityName, vendor, subject) : null;

  const candidates = subject
    ? [
        `${cve.cveID}: ${subject} Vulnerability`,
        ...(vendor && product ? [`${cve.cveID}: ${vendor} Vulnerability`] : []),
        `${cve.cveID} Vulnerability`,
      ]
    : [`${cve.cveID} Vulnerability Details`];

  const detail = isPlaceholderDescription(cve.description) ? '' : cve.description!;
  const lead = cve.isKev ? `${cve.cveID} is in CISA's Known Exploited Vulnerabilities catalog.` : `${cve.cveID}:`;

  return {
    title: fromCisa ?? fitTitle(candidates),
    description:
      plainSummary(`${lead} ${detail}`) ||
      `${cve.cveID}: severity, CVSS score, affected products and references.`,
  };
}

/** NVD placeholder text that the list API returns when the real description is stored elsewhere. */
export function isPlaceholderDescription(text: string | null | undefined): boolean {
  return !text || /^click to view full details/i.test(text.trim());
}

const count = (n: number) => n.toLocaleString('en-US');

/** Title and meta description for a vendor hub page. */
export function vendorSeo(vendor: { name: string; cveCount: number; kevCount: number }) {
  const title = fitTitle([
    `${vendor.name} Vulnerabilities: Latest CVEs and Exploited Flaws`,
    `${vendor.name} Vulnerabilities and Exploited CVEs`,
    `${vendor.name} Vulnerabilities`,
  ]);
  const description = `${count(vendor.cveCount)} ${vendor.name} CVEs with CVSS scores${
    vendor.kevCount > 0 ? `, ${count(vendor.kevCount)} of them in CISA's Known Exploited Vulnerabilities catalog` : ''
  }. See the newest ${vendor.name} vulnerabilities and the weaknesses behind them.`;
  return { title, description };
}

/** Title and meta description for a CWE hub page. */
export function cweSeo(cwe: { id: string; name: string | null; cveCount: number; kevCount: number }) {
  // MITRE's official names are long; the common name sits in brackets: "... ('Cross-site Scripting')".
  const common = cwe.name?.match(/\('([^']+)'\)/)?.[1];
  const title = fitTitle([
    ...(cwe.name ? [`${cwe.id}: ${cwe.name}`] : []),
    ...(common ? [`${cwe.id}: ${common} Vulnerabilities`, `${cwe.id}: ${common}`] : []),
    ...(cwe.name ? [`${cwe.id}: ${cwe.name.replace(/\s*\(.*\)$/, '')}`] : []),
    `${cwe.id} Vulnerabilities`,
  ]);
  const description = `${cwe.id}${cwe.name ? `, ${cwe.name}` : ''}: ${count(cwe.cveCount)} CVEs${
    cwe.kevCount > 0 ? `, ${count(cwe.kevCount)} of them known to be exploited` : ''
  }. See the newest vulnerabilities with this weakness.`;
  return { title, description: plainSummary(description, 160) };
}

/** Title and meta description for a product page (a product with known exploited vulnerabilities). */
export function productSeo(product: { vendorName: string; productName: string; kevCount: number }) {
  const name = `${product.vendorName} ${product.productName}`;
  const title = fitTitle([`${name} Vulnerabilities: Exploited CVEs and Latest Flaws`, `${name} Vulnerabilities and Exploited CVEs`, `${name} Vulnerabilities`]);
  const description = `${count(product.kevCount)} ${name} ${product.kevCount === 1 ? 'vulnerability is' : 'vulnerabilities are'} in CISA's Known Exploited Vulnerabilities catalog. See which ones attackers exploit and the newest CVEs.`;
  return { title, description: plainSummary(description, 160) };
}
