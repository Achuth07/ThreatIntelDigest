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
| Actor and CVE links | ATT&CK plus our own matching, each link with its source and confidence | Weekly |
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
- **Change history:** `/changes` keeps 90 days.
- **News:** articles are kept for their links to CVEs and threat actors. Text is limited to a short excerpt with a link to the publisher.

## Which score is which

- `cvss` on a CVE is one headline score, chosen in this order: NVD's CVSS 3.x, then a CVSS 3.x score from the CNA or CISA, then CVSS 4.0, then CVSS 2.0. Its `source` says who published it. Sorting and the `cvss_gte` and `cvss_lte` filters use the same score. `metrics` lists every score we have.
- `severity` comes from that best score.
- `epss.score` is the probability of exploitation in the next 30 days, from 0 to 1. `epss.percentile` ranks it against all other CVEs.

## Attribution

NVD, the CVE List, CISA KEV, EPSS, ATT&CK and MalwareBazaar have their own terms. Responses from `/malware/*` carry a `source` object naming MalwareBazaar and abuse.ch; credit them when you republish those counts. If you republish their data, credit them as their terms ask. News excerpts belong to their publishers; link to the original article.
