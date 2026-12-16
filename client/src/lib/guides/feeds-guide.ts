// Markdown for the free threat intelligence feeds guide (WHA-26). Parsed by lib/docs/markdown.ts.
// Terms were read from each source's own pages on 2026-12-16; anything not confirmed there says so.
export const FEEDS_GUIDE = String.raw`# Free threat intelligence feeds: 11 sources compared

A threat intelligence feed is a stream of data about attacks, malicious infrastructure or vulnerabilities that you pull into your own tools. Free feeds cost nothing to read, but "free" hides real differences: some need an account, some limit commercial use, and some cap how often you can fetch.

This guide compares 11 free sources by what they give you, what you must sign up for, which formats they use and the terms to check first. Terms were read from each source's own pages on 16 December 2026 and they change, so follow the link before you build on one. Where a page did not say, this guide says "not confirmed" instead of guessing. WhatCyber publishes one of the feeds below and it gets the same checks as the others.

## The sources at a glance

| Source | What it gives you | Account | Formats | Terms to check |
| --- | --- | --- | --- | --- |
| CISA KEV | CVEs confirmed as exploited | None stated | CSV, JSON | A licence file is linked from the page |
| EPSS (FIRST) | Chance a CVE is exploited in 30 days | None | JSON API, daily CSV file | Check the terms on FIRST's EPSS pages |
| NVD | CVE records, CVSS, affected products | API key optional | JSON API | 5 requests per 30 seconds without a key, 50 with one |
| WhatCyber feeds | New KEV entries, critical CVEs | None | RSS, JSON Feed | Link back to WhatCyber |
| abuse.ch | Malware URLs, indicators, samples | Free Auth-Key | JSON, CSV, MISP, rules | Commercial use may need a paid plan |
| AlienVault OTX | Community indicator reports ("pulses") | Free account | JSON API | Usage limits not confirmed |
| MISP default feeds | A catalogue of 111 feeds from 54 providers | Varies by feed | MISP, CSV, text | Each provider sets its own terms |
| Spamhaus DROP | Netblocks run by or hijacked by criminals | None stated | JSON | Free for any use, with credit to Spamhaus |
| Shadowserver | Reports on exposed or infected systems in your networks | Subscription | Reports, API with key | Free of charge per its page; terms not confirmed |
| OpenPhish free feed | Phishing URLs | Not stated | Text | No commercial use or redistribution without consent |
| PhishTank | Community-verified phishing URLs | Free key recommended | XML, CSV, JSON | A Cisco licence applies; not confirmed |

## Vulnerability feeds

These tell you which flaws matter. They are the ones to wire into patching, which the [guide to prioritising patches with KEV, EPSS and CVSS](/guides/prioritise-patching-kev-epss-cvss) walks through.

### CISA Known Exploited Vulnerabilities (KEV)

The [KEV catalog](https://www.cisa.gov/known-exploited-vulnerabilities-catalog) lists vulnerabilities that CISA has confirmed are being exploited. Each entry has the CVE ID, vendor and product, a required action, the date added, a federal due date and whether it is known to be used in ransomware campaigns. It is published as CSV and JSON, with a JSON schema. The page states no rate limit and no account requirement, and it links a licence file you should read before reuse. See the [glossary entry for KEV](/glossary/kev) and WhatCyber's own [KEV catalog view](/cisa-kev).

### EPSS from FIRST

The Exploit Prediction Scoring System gives each CVE a probability of being exploited in the next 30 days, recalculated daily. [FIRST's API](https://api.first.org/epss) serves the scores as JSON and its page marks the v1 endpoint as beta. The full daily scores are also available as a downloadable file. WhatCyber reads that file from epss.empiricalsecurity.com, the site of the company that builds the model with FIRST, and links to it from the [EPSS page](https://www.first.org/epss/). See the [glossary entry for EPSS](/glossary/epss).

### NVD

The [National Vulnerability Database](https://nvd.nist.gov/developers/start-here) serves CVE records with CVSS scores, weaknesses and affected products through a JSON API. A key is optional. Without one you may make 5 requests in a rolling 30 seconds, and with one 50. NIST suggests pausing about six seconds between requests either way, and the limit applies to your whole application, not each user.

### WhatCyber feeds

WhatCyber publishes two [public feeds](/feeds): the 50 newest KEV entries and the 50 most recent critical CVEs. Each is RSS 2.0 or JSON Feed 1.1, and the JSON adds CVSS, EPSS, due dates and ransomware use. No account or key is needed. Responses are cached for 15 minutes and requests that reach the servers are limited to 60 a minute and 600 an hour per IP address. If you republish the data, show a visible link to whatcyber.com. They carry only two lists, so use them for alerts, not as your only source.

## Indicator and malware feeds

These supply things you can match against logs and traffic, such as URLs, domains, hashes and addresses.

### abuse.ch

[abuse.ch](https://abuse.ch/) runs several platforms. [URLhaus](https://urlhaus.abuse.ch/api/) lists malware URLs and offers database dumps as CSV or JSON plus ready-made formats such as MISP events, Snort and Suricata rules, a hostfile and ClamAV signatures. [ThreatFox](https://threatfox.abuse.ch/api/) lists indicators of compromise tied to malware families. Both need a free Auth-Key. Under the [terms of use](https://abuse.ch/terms-of-use/), the platforms are free under fair use, volume limits apply without published numbers, and commercial use of MalwareBazaar, URLhaus and ThreatFox may require a paid subscription. The terms also bar using the data to train or improve an AI model without written consent. Dumps refresh every 5 minutes, so do not fetch more often than that. ThreatFox stopped returning indicators older than six months from 1 May 2025, and its API returns at most 7 days of indicators per call, so use the export for history. abuse.ch's Feodo Tracker page says that dataset has been empty since Operation Endgame, so do not rely on it.

### AlienVault OTX

[Open Threat Exchange](https://otx.alienvault.com/), now run by LevelBlue, is a community platform where people publish "pulses", bundles of indicators with context. A free account gives you an API key, sent in a request header. Usage limits could not be confirmed from an official page, so read LevelBlue's terms before using it in a product.

### MISP default feeds

The [MISP feed catalogue](https://www.misp-project.org/feeds/) lists 111 default feeds from 54 providers, in MISP format, CSV or plain text. It is a directory, not a service: it does not check that a feed is still available, and each provider sets its own licence, authentication and rate limits. One listed feed requires a licence, and one locks you out after each pull. Check each feed individually.

## Network and reputation feeds

### Spamhaus DROP

[Spamhaus DROP](https://www.spamhaus.org/drop/) lists IP netblocks controlled by or hijacked for criminals, as IPv4, IPv6 and ASN lists in JSON. The older text files are being deprecated. The page says DROP is free for any use, with credit to Spamhaus when used in a product. It changes daily, and Spamhaus's own pages disagree on fetch frequency, once an hour on the DROP page and once a day in an FAQ, so use the stricter once a day to avoid being firewalled.

### Shadowserver

[Shadowserver](https://www.shadowserver.org/what-we-do/network-reporting/) sends network owners reports on exposed services, compromised hosts and similar findings for the address space they own. Its page describes the reports as free of charge and offers an API with a key. Most service-scan reports update every 24 hours. It is aimed at people who run networks, not at general indicator matching, and its terms were not confirmed here.

## Phishing feeds

### OpenPhish

[OpenPhish](https://openphish.com/phishing_feeds.html) offers a limited community feed of phishing URLs as a text file, refreshed every 12 hours. Faster CSV and JSON feeds are sold. Its terms allow personal, academic or independent research use only. Commercial use and redistribution need written consent, so it is not a fit for a company's blocklist.

### PhishTank

[PhishTank](https://phishtank.org/developer_info.php) is a community database of verified phishing URLs, run by Cisco Talos. It offers XML, CSV and JSON downloads updated hourly. Without a free application key you are limited to a few downloads a day. The licence is Cisco's and was not confirmed here.

## How to choose

1. **Decide what you want to act on.** Vulnerability feeds drive patching. Indicator and reputation feeds drive detection and blocking. They solve different problems.
2. **Check the licence for commercial use.** This is where free sources differ most. abuse.ch and OpenPhish limit commercial use. Spamhaus DROP allows it with credit.
3. **Check the access method.** An Auth-Key or an account is not hard, but it ties you to a login you must maintain.
4. **Look at freshness against your need.** An hourly or daily file is fine for a blocklist review and too slow for alerting.

## Using feeds well

- **Expire indicators.** Addresses and domains are reused and cleaned up, so an old indicator can block innocent traffic. ThreatFox itself stops serving indicators after six months.
- **Test before you block.** Run a new feed in alert-only mode first and look at the false positives.
- **Add context.** A bare indicator says little. The [glossary entry on threat intelligence](/glossary/threat-intelligence) explains how raw data becomes something you can decide on, and [indicators of compromise](/glossary/ioc) covers what an indicator can and cannot prove.
- **Respect the rate limits.** Fetch no more often than a feed updates and send conditional requests where you can. Several of these providers will block a client that polls too often.
- **Record where each entry came from and when you fetched it.** You will need it when you explain a block or an alert.
- **Do not depend on one source.** Free feeds are run by small teams or by volunteers and can change terms or stop.

## About this guide

Facts about each source come from the pages linked above, read on 16 December 2026. The sources change their terms and limits, so treat this as a starting point and confirm with the source before you build on it. Corrections are welcome through the [contact page](/contact).
`;
