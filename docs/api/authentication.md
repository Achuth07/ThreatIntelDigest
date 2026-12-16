---
title: Authentication and API keys
nav: Authentication
description: How to create, send, scope, rotate and revoke WhatCyber API keys, and how to keep them out of browser code and logs.
---

# Authentication

Every request needs an API key. Send it in a header, in either form:

```bash
curl https://api.whatcyber.com/v1/kev/CVE-2024-3400 -H "X-API-Key: $WHATCYBER_API_KEY"
curl https://api.whatcyber.com/v1/kev/CVE-2024-3400 -H "Authorization: Bearer $WHATCYBER_API_KEY"
```

A key in the URL (`?api_key=...`) is refused, because URLs end up in logs, browser history and proxies.

## Creating a key

1. Sign in with Google. Keys are available to accounts with a verified Google sign-in.
2. Open [Settings > API & Integrations](/settings?tab=api-integrations) and select **Create key**.
3. Name it after where it will run, such as "SIEM enrichment" or "Nightly sync", choose its scopes and, if you like, an expiry date.
4. Copy the key. It looks like `wc_live_Ab3dEf6hJk9mNp2q.` followed by 43 more characters, and it is shown only once. We store only a hash.

You can have up to 5 active keys. Settings shows when each key was last used, which helps you find keys nothing needs any more.

To check a key from code, call `GET /me`. It works with any scope and returns the key's name, scopes and expiry, the limits with how much of each is used, and this key's requests today:

```bash
curl -H "X-API-Key: $WHATCYBER_API_KEY" https://api.whatcyber.com/v1/me
```

## Scopes

A key can only call the endpoints its scopes allow. A request outside them gets `403 insufficient_scope`, with the missing scope in `error.details.required_scope`.

| Scope | Endpoints |
| --- | --- |
| `catalog:read` | `/cves`, `/vendors`, `/changes` |
| `kev:read` | `/kev` |
| `actors:read` | `/threat-actors` |
| `news:read` | `/news`, `/sources` |
| `stats:read` | Statistics endpoints, when they launch |

Give each integration the fewest scopes it needs. New keys get every read scope unless you choose otherwise.

## Keeping keys safe

- **Never put a key in browser or mobile code.** Anyone can read it there. Call the API from your server, and have your front end call your server.
- Store keys in a secret manager or environment variables, not in source code. Keys start with `wc_live_` so secret scanners can spot leaked ones.
- Use one key per integration, so you can revoke one without breaking the others.
- Do not log full keys. The part before the dot (the key id) is safe to log.

## Rotating and revoking

To rotate a key without downtime: create a new key, deploy it, check its **Last used** time in Settings, then revoke the old one. A revoked key stops working on the very next request.

If a key leaks, revoke it in Settings straight away and create a new one.

## Errors

| Status | Code | Meaning |
| --- | --- | --- |
| 401 | `invalid_token` | No key, or the key is malformed, wrong, revoked or expired. The message is the same in every case, on purpose. |
| 403 | `insufficient_scope` | The key is valid but lacks the scope this endpoint needs. |
| 403 | `forbidden` | The account cannot use the API yet (private beta). |

See [Errors](/docs/errors) for every code.
