---
title: Rate limits
nav: Rate limits
description: WhatCyber API rate limits per IP and per account, the RateLimit headers on every response, and how to retry after a 429.
---

# Rate limits

During the beta, every request counts against these limits:

| Applies to | Limit |
| --- | --- |
| Each IP address | 30 requests a minute |
| Each account (all its keys together) | 60 requests a minute |
| Each account (all its keys together) | 1,000 requests a day |

Windows are fixed: a minute window resets on the minute, and the day window at midnight UTC. Limits for paid plans will be published with the plans.

## Headers

Every response says where you stand, following the IETF RateLimit header draft:

| Header | Meaning |
| --- | --- |
| `RateLimit-Limit` | Requests allowed in the window closest to running out |
| `RateLimit-Remaining` | Requests left in that window |
| `RateLimit-Reset` | Seconds until that window resets |
| `RateLimit-Policy` | Every window that applies, as `limit;w=seconds` |

```http
HTTP/2 200
RateLimit-Limit: 60
RateLimit-Remaining: 57
RateLimit-Reset: 41
RateLimit-Policy: 30;w=60, 60;w=60, 1000;w=86400
```

## When you hit a limit

You get `429 rate_limited` with a `Retry-After` header in seconds. Wait that long, then retry. Retrying sooner only gets more 429s.

```python
import time
import requests

def get(url, **kwargs):
    while True:
        response = requests.get(url, timeout=30, **kwargs)
        if response.status_code != 429:
            return response
        time.sleep(int(response.headers.get("Retry-After", "30")))
```

```js
async function get(url, init) {
  for (;;) {
    const response = await fetch(url, init);
    if (response.status !== 429) return response;
    const wait = Number(response.headers.get("Retry-After") ?? 30);
    await new Promise((resolve) => setTimeout(resolve, wait * 1000));
  }
}
```

A `503 unavailable` means we could not check your limits at that moment, so the request was refused rather than let through. Retry with exponential backoff, starting at a few seconds.

## Using fewer requests

- Ask for bigger pages: `page_size` goes up to 100 on lists and 500 on `/changes`.
- Filter on the server (`kev=true`, `severity=critical`, `vendor=...`) instead of downloading everything and filtering yourself.
- To keep a copy of the data, walk it once with a cursor and then poll [`/changes`](/docs/sync) every hour or so. That costs a handful of requests a day.
- Cache responses. CVE records change at most a few times a day.

## Seeing your usage

Settings shows requests per day for the last 30 days, per key and per endpoint group, and where you stand against each limit right now. Usage counts requests made with your API keys, by UTC day, and is kept for 13 months. We record only the endpoint group and the response status, never paths, query strings or request bodies.

An administrator can suspend a key that is causing problems. A suspended key is refused with `401` like a revoked one, and shows as suspended in Settings until the suspension is lifted.
