---
title: Data sources and freshness
nav: Data sources
description: Where WhatCyber API data comes from (NVD, the CVE List, CISA KEV, FIRST EPSS, MITRE ATT&CK, curated news) and how often each source is refreshed.
---

# Data sources and freshness

| Data | Source | Refreshed |
| --- | --- | --- |
| CVE records, CVSS 2 and 3, CWEs, CPE products | [NVD](https://nvd.nist.gov/) | At least daily, from NVD's last-modified feed |
| CVSS 4.0, scores from the assigning CNA, SSVC | [CVE List](https://github.com/CVEProject/cvelistV5) and CISA Vulnrichment | At least daily, with the NVD sync |
| Known exploited vulnerabilities | [CISA KEV catalog](https://www.cisa.gov/known-exploited-vulnerabilities-catalog) | Daily |
| Exploit prediction scores | [FIRST EPSS](https://www.first.org/epss/) | Daily, after FIRST publishes |
| Threat actors, techniques, software | [MITRE ATT&CK](https://attack.mitre.org/) | Weekly |
| Actor and CVE links | ATT&CK, [CISA joint advisories](https://www.cisa.gov/news-events/cybersecurity-advisories) that we read and add by hand, and our own news matching. Each link has its source and confidence | Weekly; advisories a few times a year |
| News | The curated sources listed by `GET /sources` | At least daily |
| Malware families and daily sample counts | [MalwareBazaar](https://bazaar.abuse.ch/) by abuse.ch | Daily |

## Checking freshness

`GET /status` needs no key. For each dataset it gives `last_synced_at` (our last successful refresh), `record_count`, and a `status`:

- `ok`: refreshed within its window, `stale_after_hours`.
- `degraded`: no successful refresh within the window, or the latest refresh failed. The data is still served, from the last successful refresh.
- `unknown`: no refresh recorded yet.

A recent `last_synced_at` with no new records means the source had nothing new, not that the feed stopped. The top-level `status` is `degraded` when any dataset is. The response is cached for 15 minutes, so there is no point polling it more often.

```bash
curl https://api.whatcyber.com/v1/status
```

## Coverage

- **CVEs:** every CVE NVD lists, with two tiers.
  - Published since 1 January 2021: in the main database. They appear in `GET /cves` lists, search and filters, in `/changes`, and carry EPSS and SSVC where they exist.
  - Published before 2021: in an archive, looked up by ID only. `GET /cves/CVE-2019-0708` returns the full record with `archived: true`, but these CVEs never appear in lists, search, filters or `/changes`, and have no EPSS or SSVC. CISA KEV entries are always in the main database, whatever their age.
  - An ID that NVD does not list returns `404 not_found`. A `503 unavailable` means the archive could not be read; retry shortly.
- **CISA KEV:** matches CISA's current catalog. When CISA withdraws an entry, it leaves `/kev` at the next daily refresh and the CVE returns `is_kev: false`. If you keep your own copy, reload the full list from time to time to catch this.
- **Change history:** `/changes` keeps 90 days.
- **News:** the API gives each article's headline, source, date and links to CVEs and threat actors, with a link to the original. It gives no article text: the publishers own it.

## Actor and CVE links

Each link names its source:

- `attack`: MITRE ATT&CK names the CVE for the group. Confidence is `high`.
- `advisory`: a government advisory on cisa.gov says the group exploited the CVE. `evidence` quotes it and `evidence_url` opens it. Confidence is `high`, or `low` when the advisory itself is unsure, for example "likely" or "partially overlaps".
- `news`: an article names both, which is not an attribution. Confidence is `low`.

Most CVEs have no linked actor. That means none is recorded here, not that nobody uses the CVE.

## Which score is which

- `cvss` on a CVE is one headline score, chosen in this order: NVD's CVSS 3.x, then a CVSS 3.x score from the CNA or CISA, then CVSS 4.0, then CVSS 2.0. Its `source` says who published it. Sorting and the `cvss_gte` and `cvss_lte` filters use the same score. `metrics` lists every score we have.
- `severity` comes from that best score.
- `epss.score` is the probability of exploitation in the next 30 days, from 0 to 1. `epss.percentile` ranks it against all other CVEs.

## Licences

Each source has its own terms. They apply to you when you use or republish its data, and `GET /status` lists them in `sources`, with any notice to show. Read in December 2026; the source's own page is the authority.

| Source | Used for | Licence | What you must do if you republish |
| --- | --- | --- | --- |
| [NVD](https://nvd.nist.gov/developers/terms-of-use) | CVE records, CVSS, CWEs, CPE products | NVD terms of use | Show: "This product uses the NVD API but is not endorsed or certified by the NVD." Don't use the NVD name to suggest endorsement. |
| [CVE List](https://www.cve.org/Legal/TermsOfUse) | CVE records, CNA scores | Royalty-free licence from MITRE | Keep MITRE's copyright notice and the CVE terms of use with your copy. |
| [CISA Vulnrichment](https://github.com/cisagov/vulnrichment) | CVSS 4.0, SSVC, CISA scores | CC0 1.0 | Nothing. Don't suggest CISA endorses you. |
| [CISA KEV](https://www.cisa.gov/known-exploited-vulnerabilities-catalog) | Known exploited vulnerabilities | CC0 1.0 | Nothing. Don't use the CISA logo or DHS seal, or suggest endorsement. |
| [CISA joint advisories](https://www.cisa.gov/news-events/cybersecurity-advisories) | Some actor and CVE links | None stated. US government works are not under US copyright; partner agencies may hold rights in theirs | Link to the advisory. We give only a short quote. Don't use the CISA logo or DHS seal, or suggest endorsement. |
| [FIRST EPSS](https://www.first.org/epss/) | Exploit prediction scores | Free to use | FIRST asks for credit when EPSS is used in publications or products. |
| [MITRE ATT&CK](https://attack.mitre.org/resources/legal-and-branding/terms-of-use/) | Threat actors, techniques, software | Royalty-free licence, commercial use allowed | Show: "© 2026 The MITRE Corporation. This work is reproduced and distributed with the permission of The MITRE Corporation." |
| [MITRE CWE](https://cwe.mitre.org/about/termsofuse.html) | Weakness names and descriptions | Royalty-free licence, commercial use allowed | Keep MITRE's copyright notice and the CWE terms of use with your copy. |
| [MalwareBazaar](https://abuse.ch/terms-of-use/) | Malware families and daily sample counts | abuse.ch terms of use; not an open licence | Credit MalwareBazaar (abuse.ch). Ask abuse.ch before commercial use or republishing. |
| News publishers (`GET /sources`) | Headlines and links | Owned by each publisher | Link to the original article. Don't copy article text. |

MalwareBazaar's terms allow free access for not-for-profit purposes, and say commercial users may need a paid subscription from Spamhaus. They don't mention reusing counts like ours. If you plan to use `/malware/*` data commercially or republish it, check with [abuse.ch](https://contact.abuse.ch/) first: we can't grant that permission for them. Responses from `/malware/*` carry a `source` object with the credit to show.

The [API terms](/docs/terms) also ask you to credit WhatCyber, with a link, when you show its data outside your organisation.
