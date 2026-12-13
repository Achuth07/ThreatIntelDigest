---
title: Migrating from OpenCVE
nav: Migrating from OpenCVE
description: Move an OpenCVE API integration to the WhatCyber API. Endpoint and filter mapping, authentication changes, and what WhatCyber adds, such as KEV, EPSS and change sync.
---

# Migrating from OpenCVE

If you already query CVEs through OpenCVE's API, most of your integration carries over: both APIs return paged JSON lists with `count`, `next`, `previous` and `results`, and both filter CVEs by vendor, product, weakness and severity. This page maps one onto the other. Check OpenCVE's own documentation for the exact behaviour of your version.

## Authentication

Replace your OpenCVE credentials with a WhatCyber API key in a header:

```bash
curl "https://api.whatcyber.com/v1/cves?vendor=fortinet" -H "X-API-Key: $WHATCYBER_API_KEY"
```

See [Authentication](/docs/authentication) for creating keys and choosing scopes.

## Endpoints

| What you want | WhatCyber |
| --- | --- |
| List and search CVEs | `GET /cves?search=...` |
| One CVE | `GET /cves/{id}` |
| Vendors | `GET /vendors?search=...` |
| A vendor's products | `GET /vendors/{name}/products` |
| CVEs for a vendor or product | `GET /vendors/{name}/cves`, `GET /vendors/{name}/products/{product}/cves`, or `GET /cves?vendor=...&product=...` |
| CVEs for a weakness | `GET /cves?cwe=CWE-79` |
| What changed since your last poll | `GET /changes` (see [Sync](/docs/sync)) |

Vendor and product names are CPE names, as in OpenCVE: `microsoft`, `palo_alto_networks`, `log4j`.

## Filters

| Filter | WhatCyber parameter |
| --- | --- |
| Free-text search | `search` |
| Vendor, product | `vendor`, `product` |
| Weakness | `cwe` (`CWE-79` or `79`) |
| Severity | `severity=critical,high` (several at once) |
| CVSS range | `cvss_gte`, `cvss_lte` |
| Exploited in the wild | `kev=true` |
| Likely to be exploited | `epss_gte=0.5` |
| Date ranges | `published_after`, `published_before`, `modified_after` |
| Order | `sort` by `published`, `modified`, `cvss` or `epss`, with `-` for descending |

## Fields

A WhatCyber CVE uses `cve_id` for the ID and adds, beside the CVSS scores:

- `epss`: exploit probability and percentile from FIRST.
- `is_kev` and `kev`: whether CISA lists it as exploited, with the due date and ransomware use.
- `ssvc`: CISA's exploitation, automatable and technical impact decision points.
- `products`: affected vendors and products, from CPE data.

The [API reference](/docs/reference) lists every field.

## Notifications

If you use OpenCVE to watch vendors and products, poll [`/changes`](/docs/sync) with your own vendor list today. Alerts on followed vendors and products by email, Slack, Teams and webhooks are on our roadmap.

## Differences to plan for

- **Rate limits** are per IP and per account and are reported in headers on every response. See [Rate limits](/docs/rate-limits).
- **Deep paging** stops at 10,000 results. Use `cursor=start` to walk a whole list instead (see [Pagination](/docs/pagination)).
- **Errors** share one JSON shape with a code and a request id. See [Errors](/docs/errors).
