/**
 * The glossary terms (WHA-25) that data pages link to. Separate from lib/glossary.ts so those pages
 * do not load every definition. A test checks that each slug exists.
 */
export const GLOSSARY_LINKS = {
  cve: [
    { slug: 'cve', label: 'CVE' },
    { slug: 'cvss', label: 'CVSS' },
    { slug: 'epss', label: 'EPSS' },
    { slug: 'kev', label: 'CISA KEV' },
    { slug: 'cwe', label: 'CWE' },
  ],
  kev: [
    { slug: 'kev', label: 'CISA KEV' },
    { slug: 'zero-day', label: 'Zero-day' },
    { slug: 'epss', label: 'EPSS' },
    { slug: 'ssvc', label: 'SSVC' },
    { slug: 'ransomware', label: 'Ransomware' },
  ],
  actor: [
    { slug: 'threat-actor', label: 'Threat actor' },
    { slug: 'apt', label: 'APT' },
    { slug: 'ttps', label: 'TTPs' },
    { slug: 'mitre-attack', label: 'MITRE ATT&CK' },
    { slug: 'ioc', label: 'IOC' },
  ],
} as const;

export type GlossaryContext = keyof typeof GLOSSARY_LINKS;
