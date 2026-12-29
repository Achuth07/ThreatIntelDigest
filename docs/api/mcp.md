---
title: MCP server for AI agents
nav: MCP server
description: Connect Claude Code, Cursor, VS Code and other MCP clients to WhatCyber, so an AI agent can look up CVEs, CISA KEV entries, threat actors and news.
---

# MCP server

WhatCyber has a [Model Context Protocol](https://modelcontextprotocol.io) server, so an AI agent can
look up CVEs, KEV entries, threat actors and security news while it works. It is read-only.

> **Private beta.** Like the rest of the API, the MCP server is open to invited accounts while we finish the launch. Keys from other accounts get `403` until then.

Address:

```text
https://api.whatcyber.com/mcp
```

It uses the Streamable HTTP transport and the same [API keys](/docs/authentication) as the REST API. Create a key for each agent, so you can revoke one without breaking the others.

## Connect a client

Set your key in the environment first, so it stays out of files you might share:

```bash
export WHATCYBER_API_KEY="wc_live_..."
```

### Claude Code

```bash
claude mcp add --transport http whatcyber https://api.whatcyber.com/mcp \
  --header "X-API-Key: $WHATCYBER_API_KEY"
```

This stores the key in your own Claude Code configuration. Run `/mcp` in a session to check the connection.

### Cursor

Add this to `~/.cursor/mcp.json`:

```json
{
  "mcpServers": {
    "whatcyber": {
      "url": "https://api.whatcyber.com/mcp",
      "headers": { "X-API-Key": "${env:WHATCYBER_API_KEY}" }
    }
  }
}
```

### VS Code

Add this to `.vscode/mcp.json`. VS Code asks for the key once and stores it for you:

```json
{
  "inputs": [
    { "type": "promptString", "id": "whatcyber-key", "description": "WhatCyber API key", "password": true }
  ],
  "servers": {
    "whatcyber": {
      "type": "http",
      "url": "https://api.whatcyber.com/mcp",
      "headers": { "X-API-Key": "${input:whatcyber-key}" }
    }
  }
}
```

### Other clients

Any client works if it supports Streamable HTTP and lets you set a request header. Send the key as `X-API-Key` or `Authorization: Bearer`. Clients that only accept an address and then open a sign-in page cannot connect yet.

## Tools

| Tool | What it answers | Scope |
| --- | --- | --- |
| `search_cves` | CVEs by words, vendor, product, severity, score, weakness or date | `catalog:read` |
| `get_cve` | One CVE: scores, KEV entry, SSVC, products, threat actors, references and news | `catalog:read` |
| `list_kev` | CISA KEV entries with due dates, ransomware use and the threat actors linked to each | `kev:read` |
| `get_threat_actor` | A threat actor by name, alias or ATT&CK ID, with techniques, software, CVEs and news | `actors:read` |
| `search_news` | Headlines from the last 30 days, with the CVEs and actors they name | `news:read` |
| `prioritise_cves` | Up to 50 CVEs in patching order, with the reason for each | `catalog:read` |

Try asking:

- Which KEV entries affect Fortinet, and which actors use them?
- Put these CVEs in patching order: CVE-2024-3400, CVE-2023-4966, CVE-2024-21762.
- What techniques does APT29 use, and which of its CVEs are in KEV?

## Limits

Each message to the server counts as one request against the same [rate limits](/docs/rate-limits) as the REST API. Connecting takes a few messages, and each tool call takes one. Results are kept short, to about 24,000 characters: when a list is cut, the result says how many items were left out.

## Third-party text

CVE descriptions, article titles and references are written by other people, and some of it could be written to mislead an AI agent. News in tool results carries a warning that tells the agent to treat it as data, and we remove invisible characters. No warning is a guarantee, so keep a person in the loop for any agent that can change systems or send messages.
