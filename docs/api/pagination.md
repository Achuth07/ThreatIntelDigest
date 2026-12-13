---
title: Pagination
nav: Pagination
description: Page through WhatCyber API lists with page and page_size, or walk a whole list with a signed cursor past the 10,000-result page limit.
---

# Pagination

Lists come back one page at a time, in the same envelope everywhere:

```json
{
  "count": 659,
  "next": "https://api.whatcyber.com/v1/cves?kev=true&severity=critical&page_size=2&page=2",
  "previous": null,
  "results": [{ "cve_id": "CVE-2026-147577" }, { "cve_id": "CVE-2026-145502" }]
}
```

- `count` is the total number of matches. On very large result sets it can be an estimate, and then `count_estimated` is `true`.
- `next` and `previous` are complete URLs with your filters kept, or `null` at either end. Follow them rather than building URLs yourself.

## Pages

Use `page` (from 1) and `page_size` (1 to 100, default 20). Pages reach the first 10,000 results of a query. Past that you get `400 validation_error`: narrow the filters, or use a cursor.

Pages are fine for showing results to people. They are not the right tool for copying a whole list: if a record is added or changes order while you page, you can see it twice or miss it.

## Cursors: walk a whole list

`/cves`, `/kev`, `/vendors/{name}/cves` and `/vendors/{name}/products/{product}/cves` can walk every result in a stable order (by ID) with no depth limit. Send `cursor=start`, then the `next_cursor` from each page until it is `null`:

```python
import os
import requests

session = requests.Session()
session.headers["X-API-Key"] = os.environ["WHATCYBER_API_KEY"]

params = {"kev": "true", "page_size": 100, "cursor": "start"}
while True:
    page = session.get("https://api.whatcyber.com/v1/cves", params=params, timeout=30).json()
    for cve in page["results"]:
        print(cve["cve_id"])
    if not page["next_cursor"]:
        break
    params["cursor"] = page["next_cursor"]
```

```js
const headers = { "X-API-Key": process.env.WHATCYBER_API_KEY };
let url = "https://api.whatcyber.com/v1/cves?kev=true&page_size=100&cursor=start";
while (url) {
  const page = await (await fetch(url, { headers })).json();
  for (const cve of page.results) console.log(cve.cve_id);
  url = page.next; // already carries next_cursor and your filters
}
```

Rules for cursors:

- Treat a cursor as opaque. It is signed, so an edited cursor is refused.
- Send the same filters with every page. A cursor used with different filters gets `400 validation_error`.
- `page` and `sort` are ignored while walking.

A walk gives you a snapshot. To keep it current afterwards, poll [`/changes`](/docs/sync).
