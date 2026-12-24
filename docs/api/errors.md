---
title: Errors
nav: Errors
description: Every WhatCyber API error code, its HTTP status, and what to do about it. All errors share one JSON shape with a request id.
---

# Errors

Every error has the same shape, whatever the endpoint:

```json
{
  "error": {
    "code": "validation_error",
    "message": "The request is not valid.",
    "details": { "fields": [{ "field": "page_size", "message": "Number must be less than or equal to 100" }] }
  },
  "request_id": "0b9c6a4e-3f1d-4c55-9a7e-2d8f1e6b5c43"
}
```

- Branch on `error.code`. Messages are for people and can change.
- `details` is there when there is more to say, such as the fields that failed validation.
- `request_id` is also in the `X-Request-Id` header. Quote it when you [contact us](/contact).
- New codes can be added. Handle an unknown code by its HTTP status.

## Codes

| Status | Code | What happened | What to do |
| --- | --- | --- | --- |
| 400 | `validation_error` | A parameter is missing, malformed or out of range, or a cursor does not match its filters | Fix the request using `details.fields` |
| 400 | `cursor_expired` | A `/changes` cursor is older than 90 days | Reload with a cursor walk, then poll again with `since` |
| 401 | `invalid_token` | No key, or the key is malformed, wrong, revoked or expired | Check the key, or create a new one |
| 403 | `insufficient_scope` | The key lacks the scope in `details.required_scope` | Use a key with that scope |
| 403 | `forbidden` | The account cannot use the API yet | Wait for beta access |
| 403 | `session_required` | An API key was used to manage keys | Manage keys in Settings |
| 403 | `key_required` | `GET /me` was called without an API key | Call it with your key |
| 403 | `verification_required` | The account cannot create keys | Sign in with Google |
| 400 | `terms_required` | A key was created before the current API terms were accepted | Tick the terms box in Settings, or send `accept_terms: true` |
| 403 | `mfa_required`, `mfa_invalid`, `mfa_reused` | A key was created without a good two-step sign-in code | Enter the current code from your authenticator app in Settings, or send it as `mfa_code` |
| 429 | `mfa_rate_limited` | Too many two-step sign-in codes were tried | Wait as long as the message says |
| 404 | `not_found` | No such record or route | Check the ID; CVE IDs look like `CVE-2024-3400` |
| 409 | `key_limit` | The account already has 5 active keys | Revoke one first |
| 429 | `rate_limited` | A rate limit was reached | Wait for `Retry-After` seconds |
| 500 | `internal_error` | Something broke on our side | Retry later; report it with the request id if it persists |
| 503 | `unavailable` | We could not check access just now | Retry with exponential backoff |

## Retrying

Retry `429`, `500` and `503`, never other 4xx codes: those fail the same way every time. For 429 wait for `Retry-After`. For 5xx back off exponentially, for example 2, 4, 8 and 16 seconds, then give up and alert.
