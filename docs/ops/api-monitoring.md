# API monitoring, alerts and cost (WHA-74)

## Request log

Every v1 request writes one JSON line (`server/api-v1/request-log.ts`):

```json
{"api_request":{"dt":"2026-12-20T10:00:00.000Z","request_id":"…","method":"GET","route":"/v1/cves/:id","status":200,"duration_ms":41.2,"auth":"key","key_id":"…","user_id":12,"region":"iad1"}}
```

It records the route pattern, not the path, query or body, and never the key secret, session token or IP. The line goes to the function log (Vercel keeps runtime logs for 1 hour on Hobby) and, once two environment variables are set, to Better Stack, after the response has been sent. Nothing here touches the database.

### Turning on Better Stack

1. In Better Stack: Telemetry → Sources → Connect source → HTTP. Copy the source token and the ingesting host.
2. In Vercel, add `BETTERSTACK_SOURCE_TOKEN` and `BETTERSTACK_INGEST_URL` (`https://<ingesting host>`) for Production, then redeploy.

Without them the API only writes the line to the function log.

### Alerts to set up in Better Stack

| Alert | Condition |
| -- | -- |
| Server errors | `status >= 500` in more than 2% of requests over 5 minutes |
| Slow responses | p95 of `duration_ms` above 1,500 over 10 minutes |
| Database or limiter down | any `status = 503` (the API answers 503 when it cannot check limits) |
| Uptime | HTTP monitor on `https://api.whatcyber.com/v1/openapi.json`, every 3 minutes |
| Stale data | keyword monitor on `https://api.whatcyber.com/v1/status`, every hour: alert when the body contains `"degraded"` |

Every v1 request except `/v1/openapi.json` reads or writes Postgres (rate limiting, and `/status` reads dataset freshness). Neon sleeps only after 5 idle minutes, so a frequent check on any other route would keep it awake all month, about $19 at the minimum size. The spec route checks that the function is up without touching the database; `/status` is checked hourly for the data itself.

## Vercel limits

On Hobby, Vercel includes 1 million function invocations, 4 hours of active CPU and 360 GB-hours of memory a month. Going over pauses every production deployment, the website included, usually until the 30-day period ends. Vercel's terms also limit Hobby to non-commercial use, so paid API plans need Vercel Pro.

## Cost per million API calls

Estimate from published prices (December 2026), before load testing. Replace the assumptions with measured values after the k6 run (`scripts/load/v1-load.js`).

Assumptions: 20 ms of active CPU and about 150 ms in flight per request, 2 GB instances in iad1, requests spread evenly over the month.

| Service | Cost per million calls | Notes |
| -- | -- | -- |
| Vercel invocations | $0.60 | Pro on-demand rate; included up to 1 million on Hobby |
| Vercel active CPU | about $0.71 | 1M × 20 ms = 5.6 CPU-hours at $0.128 |
| Vercel memory | up to about $0.88 | 1M × 150 ms × 2 GB = 83 GB-hours at $0.0106; less when requests share an instance |
| Neon | see below | every request writes rate-limit and usage counters |
| Cloudflare R2 | about $0.36 | one read per CVE lookup (class B); free up to 10 million a month |
| Better Stack logs | $0 | about 0.3 GB per million lines; 3 GB a month free |
| **Per-call total** | **about $2.50** | |

Neon is billed for time awake, not per query. Steady API traffic, even one request every few minutes, keeps it awake: about $19 a month at the minimum 0.25 CU, up to $77 at 1 CU. That fixed cost dominates until traffic reaches tens of millions of calls a month. Moving the rate-limit and usage counters off Postgres would let Neon sleep between API calls.
