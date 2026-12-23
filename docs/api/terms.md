---
title: API terms of use
nav: API terms
description: The terms for using the WhatCyber API: acceptable use, attribution, the rules of each data source, no warranty, and when we suspend keys.
---

# API terms of use

Last updated: 23 December 2026

These terms apply to the WhatCyber API at `https://api.whatcyber.com` and to the keys you create for it. They add to the [WhatCyber terms of service](/terms) and [privacy policy](/privacy). You accept them when you create your first API key. If you use the API for an organisation, you accept them for that organisation.

## Acceptable use

You may use the API to look up, analyse and display vulnerability and threat data in your own tools and products, such as a SIEM, a ticketing system, a dashboard or an internal report.

You must not:

- resell or give away the raw data, or offer it as a feed or API of your own, as a substitute for this API;
- share your keys, or use several accounts or keys to get around the [rate limits](/docs/rate-limits);
- attack, probe or overload the API, or try to get at data that is not yours;
- use the API for anything illegal, or against anyone without their permission;
- present our data, or the sources' data, as endorsed by WhatCyber, NVD, CISA, MITRE, FIRST or a news publisher.

## Attribution

If you show WhatCyber data to people outside your organisation, for example on a public website or in a product, credit it as "Data from WhatCyber" with a link to `https://www.whatcyber.com`. Internal use needs no credit.

## The sources' own rules

Most of the data comes from public sources with their own terms. They apply to you too, and the API gives you what you need to follow them: `GET /status` lists every source with its licence, terms and any notice to show, and [Data sources](/docs/data-sources#licences) explains each one. In short:

- **NVD:** show "This product uses the NVD API but is not endorsed or certified by the NVD." where you use NVD data, and don't use the NVD name to suggest endorsement.
- **MITRE (CVE List, ATT&CK, CWE):** keep MITRE's copyright notice and the licence with any copy you redistribute.
- **FIRST EPSS:** credit FIRST when you publish EPSS scores.
- **CISA (KEV, Vulnrichment):** public domain under CC0. Don't use the CISA logo or DHS seal, or suggest CISA endorses you.
- **MalwareBazaar (abuse.ch):** credit MalwareBazaar. Its terms are for not-for-profit use, and commercial users may need a subscription from Spamhaus. We can't grant that permission, so ask abuse.ch before you use `/malware/*` data commercially or republish it.
- **News:** the API gives only headlines and links. The articles belong to their publishers: link to them, and don't copy their text.

## No warranty

The API and its data are provided "as is" and "as available". We, and the sources, make no promise that the data is complete, accurate or up to date, or that the API will always be available. Check anything you rely on for a security decision against the original source. To the extent the law allows, we are not liable for losses that come from using the API or its data.

## Limits, suspension and ending access

We set rate limits and may change them. We may suspend or revoke a key, or an account's access to the API, if it breaks these terms, puts the service or other users at risk, or is being used abusively. Where we can, we will tell you why and give you a chance to fix it first. You can stop using the API and revoke your keys at any time.

## What we record

For each request made with a key, we record the key, the endpoint group, the response status and the time, to enforce limits, show your usage in Settings and keep the service running. We do not record query strings or request bodies. See the [privacy policy](/privacy) for how long we keep it.

## Changes

We may change these terms. We will date each version here, announce significant changes in the [changelog](/docs/changelog), and ask you to accept the new version before you create your next key. Continuing to use existing keys after a change means you accept it.

## Contact

Questions about these terms: contact@whatcyber.com or the [contact page](/contact).
