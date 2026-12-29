---
title: WhatCyber API documentation
nav: Quick start
description: Query CVEs, the CISA KEV catalog, EPSS scores, threat actors and security news with the WhatCyber REST API. Make your first call in five minutes.
---

# WhatCyber API

The WhatCyber API gives you the data behind WhatCyber as JSON: CVEs with CVSS, EPSS, SSVC and affected products, the CISA Known Exploited Vulnerabilities catalog, MITRE ATT&CK threat actors with their techniques and CVEs, and security news linked to both.

> **Private beta.** The API is open to invited accounts while we finish the launch. Keys from other accounts get `403 forbidden` until then.

Base URL:

```text
https://api.whatcyber.com/v1
```

## Quick start

### 1. Create a key

Sign in with Google, open [Settings > API & Integrations](/settings?tab=api-integrations), and select **Create key**. Copy the key straight away: it starts with `wc_live_` and is shown only once.

Keep the key on a server or in a secret store. Never put it in browser code, a mobile app or a public repository: anyone who has it can use your quota.

### 2. Make a call

Fetch Log4Shell. Replace `$WHATCYBER_API_KEY` with your key, or export it first.

```bash
curl https://api.whatcyber.com/v1/cves/CVE-2021-44228 \
  -H "X-API-Key: $WHATCYBER_API_KEY"
```

```python
import os
import requests

response = requests.get(
    "https://api.whatcyber.com/v1/cves/CVE-2021-44228",
    headers={"X-API-Key": os.environ["WHATCYBER_API_KEY"]},
    timeout=30,
)
response.raise_for_status()
cve = response.json()
print(cve["cve_id"], cve["severity"], cve["epss"]["score"], cve["is_kev"])
```

```js
const response = await fetch("https://api.whatcyber.com/v1/cves/CVE-2021-44228", {
  headers: { "X-API-Key": process.env.WHATCYBER_API_KEY },
});
if (!response.ok) throw new Error(`WhatCyber API: ${response.status}`);
const cve = await response.json();
console.log(cve.cve_id, cve.severity, cve.epss.score, cve.is_kev);
```

You get the CVE with its scores, KEV entry, weaknesses and affected products. Every field is described in the [API reference](/docs/reference).

### 3. Ask a real question

Critical CVEs that are being exploited, newest first:

```bash
curl "https://api.whatcyber.com/v1/cves?kev=true&severity=critical&sort=-published&page_size=10" \
  -H "X-API-Key: $WHATCYBER_API_KEY"
```

```python
params = {"kev": "true", "severity": "critical", "sort": "-published", "page_size": 10}
response = requests.get(
    "https://api.whatcyber.com/v1/cves",
    params=params,
    headers={"X-API-Key": os.environ["WHATCYBER_API_KEY"]},
    timeout=30,
)
for cve in response.json()["results"]:
    print(cve["cve_id"], cve["title"])
```

```js
const url = new URL("https://api.whatcyber.com/v1/cves");
url.search = new URLSearchParams({ kev: "true", severity: "critical", sort: "-published", page_size: "10" });
const page = await (await fetch(url, { headers: { "X-API-Key": process.env.WHATCYBER_API_KEY } })).json();
for (const cve of page.results) console.log(cve.cve_id, cve.title);
```

## What you can query

| Endpoint | What it returns | Scope |
| --- | --- | --- |
| `GET /cves`, `GET /cves/{id}` | CVEs with CVSS 2 to 4, EPSS, SSVC, KEV status, CWEs and products | `catalog:read` |
| `GET /vendors` and sub-routes | Vendors and products from CPE data, with their CVEs | `catalog:read` |
| `GET /changes` | Every change to every CVE, for keeping a copy in sync | `catalog:read` |
| `GET /kev`, `GET /kev/{cve_id}` | The CISA KEV catalog with due dates and ransomware use | `kev:read` |
| `GET /threat-actors` and sub-routes | ATT&CK groups with techniques, CVEs and news | `actors:read` |
| `GET /news`, `GET /sources` | Security news from curated sources, linked to CVEs and actors | `news:read` |
| `GET /me` | Your key's name, scopes and expiry, your limits and today's usage | any |
| `GET /status` | When each dataset was last refreshed, and whether it is healthy | no key needed |

## Next steps

- [Authentication](/docs/authentication): keys, scopes and rotation.
- [Rate limits](/docs/rate-limits): the limits and how to stay inside them.
- [Pagination](/docs/pagination): pages, and cursors for whole lists.
- [Sync](/docs/sync): keep a local copy up to date with `/changes`.
- [MCP server](/docs/mcp): connect an AI agent such as Claude Code or Cursor.
- [Errors](/docs/errors): every error code and what to do about it.
- [Data sources](/docs/data-sources): where the data comes from and how fresh it is.
- [API reference](/docs/reference): every endpoint, parameter and field, with examples. The OpenAPI 3.1 document is at `https://api.whatcyber.com/v1/openapi.json` for Postman and code generators.
