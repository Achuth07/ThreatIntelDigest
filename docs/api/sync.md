---
title: Sync and bulk data
nav: Sync and bulk
description: Keep a local copy of WhatCyber CVE and KEV data up to date. Walk the data once with a cursor, then poll /changes for every change exactly once.
---

# Sync and bulk data

To keep your own copy of the data, for a SIEM, a data warehouse or an internal tool:

1. **Load once.** Walk the lists you need with `cursor=start` (see [Pagination](/docs/pagination)).
2. **Stay current.** Poll `GET /changes` every hour or so and apply what it returns.

`/changes` returns every change to every CVE in the order we recorded it, including new CVEs, score changes, KEV additions and EPSS jumps. A client that keeps following its cursor sees each change exactly once, even while we are writing new data.

## Polling /changes

The first call has no cursor. Pass `since` to start from a point in time, or leave it out to start from the oldest change we keep (90 days). Store `next_cursor` from every response, **even when there are no results**, and send it next time.

```python
import json
import os
import pathlib
import requests

STATE = pathlib.Path("whatcyber-cursor.json")
session = requests.Session()
session.headers["X-API-Key"] = os.environ["WHATCYBER_API_KEY"]

def poll():
    state = json.loads(STATE.read_text()) if STATE.exists() else {}
    params = {"page_size": 500}
    if "cursor" in state:
        params["cursor"] = state["cursor"]
    else:
        params["since"] = "2026-12-01T00:00:00Z"
    while True:
        page = session.get("https://api.whatcyber.com/v1/changes", params=params, timeout=30).json()
        for change in page["results"]:
            apply(change)  # for example, re-fetch change["links"]["cve"]
        STATE.write_text(json.dumps({"cursor": page["next_cursor"]}))
        if not page["has_more"]:
            return
        params = {"page_size": 500, "cursor": page["next_cursor"]}
```

```js
import { readFile, writeFile } from "node:fs/promises";

const headers = { "X-API-Key": process.env.WHATCYBER_API_KEY };

export async function poll(apply) {
  const saved = JSON.parse(await readFile("whatcyber-cursor.json", "utf8").catch(() => "{}"));
  let url = saved.cursor
    ? `https://api.whatcyber.com/v1/changes?page_size=500&cursor=${encodeURIComponent(saved.cursor)}`
    : "https://api.whatcyber.com/v1/changes?page_size=500&since=2026-12-01T00:00:00Z";
  for (;;) {
    const page = await (await fetch(url, { headers })).json();
    for (const change of page.results) await apply(change);
    await writeFile("whatcyber-cursor.json", JSON.stringify({ cursor: page.next_cursor }));
    if (!page.has_more) return;
    url = page.next;
  }
}
```

- `has_more: true` means fetch `next` straight away. `false` means you are up to date: wait, then poll again with the stored cursor.
- Save the cursor after you apply a page, so a crash repeats at most one page.
- Changes appear about two minutes after we record them. This delay is what makes "exactly once" hold while writes are still in flight.

## A change

```json
{
  "id": "129F65D6-CAF9-4CD3-B6FA-8FBBCCD5E17D",
  "cve_id": "CVE-2026-80325",
  "event": "CVE CISA KEV Update",
  "change_types": ["kev_added"],
  "nvd_types": ["Date Added", "Due Date", "Required Action"],
  "changed_at": "2026-12-04T20:00:00.823Z",
  "recorded_at": "2026-12-13T20:27:05.473Z",
  "links": { "cve": "https://api.whatcyber.com/v1/cves/CVE-2026-80325" }
}
```

`changed_at` is when the change happened at the source. `recorded_at` is when we stored it, which is the order `/changes` follows. Sources often publish late, so `changed_at` can be hours or days earlier.

`change_types` can hold `new_cve`, `cvss`, `description`, `references`, `weaknesses`, `products`, `ssvc`, `kev_added`, `kev_updated`, `rejected` and `epss_jump`. New types may be added, so ignore ones you do not know.

## Filtering

- `change_type=kev_added,epss_jump` returns only those types. Useful for alerting.
- `cve=CVE-2024-3400` follows a single CVE.

Send the same filters with every request in a sequence. A cursor used with different filters gets `400 validation_error`.

## Expired cursors

We keep changes for 90 days. A cursor older than that gets `400 cursor_expired`, because changes you never saw are gone. Reload what you need with a cursor walk, then start polling again with `since`.
