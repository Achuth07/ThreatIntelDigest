---
title: Data sources and freshness
nav: Data sources
description: Where WhatCyber API data comes from (NVD, the CVE List, CISA KEV, FIRST EPSS, MITRE ATT&CK, curated news) and how often each source is refreshed.
---

# Data sources and freshness

| Data | Source | Refreshed |
| --- | --- | --- |
| CVE records, CVSS 2 and 3, CWEs, CPE products | [NVD](https://nvd.nist.gov/) | Several times a day, from NVD's last-modified feed |
| CVSS 4.0, scores from the assigning CNA, SSVC | [CVE List](https://github.com/CVEProject/cvelistV5) and CISA Vulnrichment | Several times a day, with the NVD sync |
| Known exploited vulnerabilities | [CISA KEV catalog](https://www.cisa.gov/known-exploited-vulnerabilities-catalog) | Daily |
| Exploit prediction scores | [FIRST EPSS](https://www.first.org/epss/) | Daily, after FIRST publishes |
| Threat actors, techniques, software | [MITRE ATT&CK](https://attack.mitre.org/) | Weekly |
| Actor and CVE links | ATT&CK plus our own matching, each link with its source and confidence | Weekly |
| News | The curated sources listed by `GET /sources` | Every 6 hours |

## Coverage

- **CVEs:** every CVE published since 1 January 2021. Coverage of older CVEs is partial.
- **Change history:** `/changes` keeps 90 days.
- **News:** articles are kept for their links to CVEs and threat actors. Text is limited to a short excerpt with a link to the publisher.

## Which score is which

- `cvss` on a CVE is one headline score, chosen in this order: NVD's CVSS 3.x, then a CVSS 3.x score from the CNA or CISA, then CVSS 4.0, then CVSS 2.0. Its `source` says who published it. Sorting and the `cvss_gte` and `cvss_lte` filters use the same score. `metrics` lists every score we have.
- `severity` comes from that best score.
- `epss.score` is the probability of exploitation in the next 30 days, from 0 to 1. `epss.percentile` ranks it against all other CVEs.

## Attribution

NVD, the CVE List, CISA KEV, EPSS and ATT&CK have their own terms. If you republish their data, credit them as their terms ask. News excerpts belong to their publishers; link to the original article.
