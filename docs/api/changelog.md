---
title: API changelog and versioning policy
nav: Changelog
description: Dated changes to the WhatCyber API, and the versioning policy that decides what counts as a breaking change.
---

# Changelog

Changes to the v1 API at `https://api.whatcyber.com/v1`, newest first. The OpenAPI document is at
`https://api.whatcyber.com/v1/openapi.json`; the [API reference](/docs/reference) renders it.

## Versioning policy

- **Additions are not breaking.** New endpoints, new optional parameters, new response fields,
  new error codes and new values in fields documented as open lists (such as `change_types`) can
  arrive in any release. Clients must ignore fields they do not know and handle unknown error
  codes by their HTTP status.
- **Breaking changes need a new major version.** Removing or renaming a field, endpoint or
  parameter, changing a type, making an optional parameter required, or narrowing accepted values
  ships as `/v2`. v1 keeps its behaviour.
- **Deprecation lasts at least 12 months.** A deprecated version or endpoint keeps working for
  12 months or more. Its responses carry a `Deprecation` header (when it was deprecated) and a
  `Sunset` header (when it stops), and the change is announced here first.
- **Fixes are not breaking** when the old behaviour contradicted the documentation.
- **Every change is dated here.** Pull requests that change the spec in a breaking way fail CI
  unless they add an entry below marked **Breaking** (the source is `docs/api/changelog.md`).

## 2027-01-01

- `/kev` and `is_kev` now drop entries that CISA has withdrawn from its catalog. Before, they stayed listed.

## 2026-12-30

- Threat actor and CVE links have a new source, `advisory`: a government advisory on cisa.gov says the
  actor exploited the CVE. It appears in `source` on `GET /cves/{id}` and `GET /kev/{cve_id}`, and in
  `sources` on `GET /threat-actors/{id}/cves`, with a quote in `evidence` and the advisory in `evidence_url`.
  Confidence is `high`, or `low` when the advisory itself is unsure. See
  [Actor and CVE links](/docs/data-sources#actor-and-cve-links).

## 2026-12-29

- New [MCP server](/docs/mcp) for AI agents at `https://api.whatcyber.com/mcp`, with the same keys and
  limits as the REST API. The REST API is unchanged.

## 2026-12-24

- Two-step sign-in: when it is on for an account, `POST /account/keys` needs `mfa_code` and answers
  `403 mfa_required`, `mfa_invalid` or `mfa_reused`, or `429 mfa_rate_limited`, without a good one.
  `GET /account/keys` reports `mfa_code_required`. API keys cannot call these routes, so
  integrations are unaffected.

## 2026-12-23

- `GET /news` and `GET /news/{id}` no longer return article text: `summary` is now always `null`.
  The field stays, with the same type, so clients keep working. Publishers own their articles, so
  the API gives the headline and a link to the original. Fetch the article from `url` if you need it.
- `GET /status` has a new `sources` list: each data source with its licence, terms and the notice
  to show when you republish its data. See [Data sources](/docs/data-sources#licences).
- Published the [API terms of use](/docs/terms). Creating your first key in Settings now asks you to
  accept them. `POST /account/keys` takes `accept_terms: true` and answers `400 terms_required`
  until the current terms are accepted; `GET /account/keys` reports `terms_accepted`. API keys
  cannot call these routes, so integrations are unaffected.

## 2026-12-14

- Added `GET /me`: the calling key's name, scopes and expiry, the plan, each limit with what is
  used, and the key's requests today.
- Added `GET /status`, which needs no key: when each dataset (CVEs, KEV, EPSS, CWEs, threat
  actors, news, malware) was last refreshed, its record count, and `ok`, `degraded` or `unknown`.
- Added the `key_required` error code, returned when `GET /me` is called with a session token.
- Added `GET /account/api-usage`: your requests per day, per key and per endpoint group, and your
  standing against each rate limit. Signed-in Settings only; API keys cannot call it.
- Added `suspended_at` to API keys. A suspended key is refused like a revoked one until an
  administrator lifts the suspension.

## 2026-12-22

- `GET /cves/{id}` now finds CVEs published before 2021 (the full NVD history). They come from an archive: the response has `archived: true`, they do not appear in `GET /cves` lists, search, filters or `/changes`, and they have no EPSS or SSVC. Every CVE detail response has the new `archived` field (`false` for CVEs in the main database).
- `GET /cves/{id}` can return `503 unavailable` if the archive cannot be read.

## 2026-12-21

- Added `GET /stats/top-cwes` and `GET /stats/industries`: the same two lists the dashboard shows. Scope `stats:read`.
- Added `GET /malware/families` and `GET /malware/daily`: malware families seen in MalwareBazaar with total samples and first and last day, and samples per day (at most 366 days per request). Responses carry a `source` object crediting MalwareBazaar (abuse.ch). Scope `stats:read`.

## 2026-12-20

- Added `GET /weaknesses`, `GET /weaknesses/{cwe_id}` and `GET /weaknesses/{cwe_id}/cves`: the CWE
  catalog with how many CVEs and KEV entries list each weakness. Search by id or name.
- The catalog now holds MITRE's full CWE list (weaknesses and groupings, deprecated and obsolete
  ones included), plus NVD's two placeholders `NVD-CWE-noinfo` and `NVD-CWE-Other`, so every
  `weaknesses` value on a CVE resolves.
- The `cwe` filter on `GET /cves` also takes `NVD-CWE-noinfo` and `NVD-CWE-Other`.

## 2026-12-13

- Added `GET /changes`: every change to every CVE, in the order recorded, with a signed cursor.
- Added `cursor=start` walks to `GET /cves`, `GET /kev` and the vendor and product CVE lists.
- Added `PATCH /account/keys/{id}` to rename a key.
- The OpenAPI document is now public at `/v1/openapi.json`, with operation ids, examples, error
  responses and rate-limit headers for every route.

## 2026-12-13 and earlier: beta

- `GET /vendors` and its product routes (2026-12-13).
- API keys only for accounts with a verified sign-in (2026-12-13).
- `GET /kev`, `GET /threat-actors` with techniques, CVEs and articles, `GET /news` and
  `GET /sources` (2026-12-03).
- `GET /cves` and `GET /cves/{id}` (2026-11-25).
- API keys with scopes (2026-11-23).
