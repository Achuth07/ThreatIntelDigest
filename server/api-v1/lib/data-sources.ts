// Where each dataset comes from, under what terms, and the notice anyone republishing it must show
// (WHA-73). Served in GET /v1/status and summarised in docs/api/data-sources.md; keep them in step.
// Terms were read from each publisher's own page in December 2026.

export interface DataSource {
  id: string;
  name: string;
  publisher: string;
  datasets: string[];
  licence: string;
  terms_url: string;
  notice: string | null;
}

const YEAR = new Date().getUTCFullYear();

export const DATA_SOURCES: DataSource[] = [
  {
    id: 'nvd', name: 'National Vulnerability Database', publisher: 'NIST', datasets: ['cves'],
    licence: 'NVD terms of use', terms_url: 'https://nvd.nist.gov/developers/terms-of-use',
    notice: 'This product uses the NVD API but is not endorsed or certified by the NVD.',
  },
  {
    id: 'cve_list', name: 'CVE List', publisher: 'The MITRE Corporation (CVE Program)', datasets: ['cves'],
    licence: 'CVE terms of use: royalty-free licence to reproduce and redistribute', terms_url: 'https://www.cve.org/Legal/TermsOfUse',
    notice: `CVE® data © ${YEAR} The MITRE Corporation, used under the CVE Program terms of use (https://www.cve.org/Legal/TermsOfUse).`,
  },
  {
    id: 'vulnrichment', name: 'CISA Vulnrichment', publisher: 'CISA', datasets: ['cves'],
    licence: 'CC0 1.0', terms_url: 'https://github.com/cisagov/vulnrichment/blob/develop/LICENSE', notice: null,
  },
  {
    id: 'cisa_kev', name: 'Known Exploited Vulnerabilities catalog', publisher: 'CISA', datasets: ['kev'],
    licence: 'CC0 1.0', terms_url: 'https://www.cisa.gov/sites/default/files/licenses/kev/license.txt', notice: null,
  },
  {
    id: 'cisa_advisories', name: 'Joint cybersecurity advisories', publisher: 'CISA and partner agencies', datasets: ['threat_actors'],
    licence: 'No licence stated. US government works are not under US copyright; partner agencies may hold rights in theirs. The API gives only a short quote and a link.', terms_url: 'https://www.cisa.gov/news-events/cybersecurity-advisories', notice: null,
  },
  {
    id: 'epss', name: 'Exploit Prediction Scoring System', publisher: 'FIRST', datasets: ['epss'],
    licence: 'Free to use; attribution requested', terms_url: 'https://www.first.org/epss/faq',
    notice: 'EPSS scores from FIRST, https://www.first.org/epss',
  },
  {
    id: 'attack', name: 'MITRE ATT&CK', publisher: 'The MITRE Corporation', datasets: ['threat_actors'],
    licence: 'ATT&CK terms of use: royalty-free licence, including commercial use', terms_url: 'https://attack.mitre.org/resources/legal-and-branding/terms-of-use/',
    notice: `© ${YEAR} The MITRE Corporation. This work is reproduced and distributed with the permission of The MITRE Corporation.`,
  },
  {
    id: 'cwe', name: 'Common Weakness Enumeration', publisher: 'The MITRE Corporation', datasets: ['cwes'],
    licence: 'CWE terms of use: royalty-free licence, including commercial use', terms_url: 'https://cwe.mitre.org/about/termsofuse.html',
    notice: `CWE™ © 2006–${YEAR} The MITRE Corporation, used under the CWE terms of use (https://cwe.mitre.org/about/termsofuse.html).`,
  },
  {
    id: 'news_publishers', name: 'Security news publishers', publisher: 'Each publisher listed by GET /v1/sources', datasets: ['news'],
    licence: 'Owned by each publisher. The API gives only the headline and a link to the original article.', terms_url: 'https://www.whatcyber.com/docs/data-sources',
    notice: null,
  },
  {
    id: 'malwarebazaar', name: 'MalwareBazaar', publisher: 'abuse.ch (Spamhaus)', datasets: ['malware'],
    licence: 'abuse.ch terms of use: not-for-profit access; commercial use may need a paid subscription. Not an open licence.', terms_url: 'https://abuse.ch/terms-of-use/',
    notice: 'Malware data from MalwareBazaar by abuse.ch, https://bazaar.abuse.ch',
  },
];
