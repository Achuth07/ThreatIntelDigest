// Markdown for the patch prioritisation guide (WHA-26). Parsed by lib/docs/markdown.ts.
// The thresholds match the CVE prioritiser (lib/prioritise-content.ts), a test keeps them in step.
export const PRIORITISE_GUIDE = String.raw`# How to prioritise vulnerability patching with KEV, EPSS and CVSS

Patch the vulnerabilities in the CISA KEV catalog first, because they are the ones known to be exploited. Rank everything else by EPSS, the estimated chance of exploitation in the next 30 days, and by CVSS severity, then move up anything on an internet-facing or business-critical system.

That order works because the three signals answer different questions, and no one of them is enough alone. This guide explains what each one tells you, gives a four-tier order you can apply to a scanner's output, and shows where public data stops and your own knowledge of your systems has to take over.

## What each signal tells you

| Signal | Question it answers | Where it falls short |
| --- | --- | --- |
| CVSS | How bad could this flaw be? | Says nothing about whether anyone will attack it. A high score is not a prediction. |
| EPSS | How likely is exploitation in the next 30 days? | A snapshot that changes daily. A new CVE can score low until exploit code appears. |
| CISA KEV | Is it already being exploited? | Backward-looking, and not every exploited flaw is listed. A CVE missing from KEV is not proven safe. |

CVSS is maintained by FIRST and rates severity from 0.0 to 10.0. EPSS, also from FIRST, is a probability from 0 to 1 that is usually shown as a percentage. KEV is the US Cybersecurity and Infrastructure Security Agency's list of vulnerabilities with reliable evidence of exploitation, and each entry carries a due date for federal agencies. The glossary has short entries for [CVSS](/glossary/cvss), [EPSS](/glossary/epss) and [KEV](/glossary/kev).

## A four-tier order

Apply these in order. The first rule that matches decides the tier. They are the rules used by WhatCyber's [CVE prioritiser](/tools/cve-prioritiser).

| Tier | Rule | What to do |
| --- | --- | --- |
| Patch now | The CVE is in the CISA KEV catalog | Fix first. Within the tier, put ransomware-linked entries first, then the earliest CISA due date. |
| Patch soon | Not in KEV, but EPSS is 10% or higher, or CVSS v3 is 9.0 or higher | Schedule within days, not weeks. |
| Plan the fix | Not in KEV, with CVSS v3 of 7.0 or higher, or EPSS of 1% or higher | Include in the next planned patch window. |
| Routine | Everything else | Fix in your normal patch cycle. |

These thresholds are a starting point, not a standard. Run the rules over your last few months of findings, see how many land in each tier, and adjust until the top tiers are a size your team can actually clear.

KEV comes first because it is the only signal that confirms exploitation has already happened. Once a CVE is listed, asking how likely exploitation is no longer helps. CISA's directive BOD 22-01, which created the catalog, set the expectation that federal agencies fix entries by their due dates, and many other organizations use the catalog the same way.

## Adjust for your own systems

Public data cannot see your environment. Before you accept a tier, ask:

- **Is the affected system reachable from the internet?** An exposed system should move up a tier.
- **What does it hold or control?** A flaw on a domain controller or a customer database is worth more urgency than the same flaw on a test machine.
- **Is there a control that already blocks the attack?** A mitigation, segmentation or a disabled feature can justify a later date, but write down why.
- **Is there a patch, and what does it cost?** If the fix means downtime, plan the window, and apply the vendor's mitigation in the meantime.

Some teams use a decision tree instead of scores. [SSVC](/glossary/ssvc) is one, and it ends in an action rather than a number. Use whichever your team will apply consistently.

## Two examples

These are real entries from WhatCyber's data, read on 16 December 2026. EPSS changes daily, so the figures will have moved by the time you read this.

**A low CVSS that goes first.** [CVE-2026-23871](/cve/CVE-2026-23871) is an input validation flaw in WhatsApp. Its CVSS v3 score is 3.5, low severity, and EPSS was under 3%. CISA added it to KEV on 9 December 2026 with a federal due date of 23 December. By severity alone it would sit near the bottom of a scanner's list. Because it is in KEV, it is Patch now.

**A critical CVSS that waits a little.** [CVE-2026-150804](/cve/CVE-2026-150804) is a path traversal flaw in an open source component, published on 14 December 2026. Its CVSS v3 score is 9.9, critical, and EPSS was under 1%. It is not in KEV. CVSS 9.0 or higher puts it in Patch soon. The record notes that exploit code has been published, so a team that runs this component on an exposed system should treat it as more urgent, and one that does not run it can leave it at that tier.

The first shows why severity alone misleads. The second shows why EPSS alone does too: a low probability today is not a promise, especially when exploit code is public.

## Mistakes to avoid

- **Multiplying CVSS by EPSS.** Sophos reports that the EPSS authors discourage combining them into one number, because CVSS is an ordinal rating and the two should be considered together but separately. [Sophos sets out the reasoning](https://www.sophos.com/en-us/blog/prioritizing-patching-a-deep-dive-into-frameworks-and-tools-part-2-alternative-frameworks).
- **Treating low severity as safe.** The first example above is low severity and exploited.
- **Treating KEV as complete.** It lists confirmed exploitation that CISA has evidence for and a way to fix. Other flaws are exploited too.
- **Relying on EPSS for brand-new CVEs.** Scores arrive a day or more after publication and rise as exploit code appears. Check again after a few days.
- **Using one score for everything.** Each signal has a blind spot, which is why the tiers combine them.

## How quickly KEV moves

Fast. WhatCyber's [monthly KEV reports](/reports/kev) measure the days between a CVE's publication in NVD and its listing in KEV. The median was 3 days in September 2026, 10 in October and 6 in November, and each month 1 to 6 entries were more than a year old when CISA listed them. A process that reads KEV once a quarter will miss most of what matters. Check it daily.

## Putting it into practice

1. **Collect your findings.** Export the CVE IDs from your scanner or asset inventory.
2. **Rank them.** Paste up to 200 CVE IDs into the [CVE prioritiser](/tools/cve-prioritiser) to sort them into the four tiers. Nothing you paste is stored, and you can export the ranked list as CSV.
3. **Check your exposure.** The [KEV exposure checker](/tools/kev-exposure-checker) lists every KEV entry affecting the vendors and products you choose.
4. **Subscribe to new entries.** The [KEV feed](/feeds) has the 50 newest entries as RSS or JSON, with CVSS, EPSS, due dates and ransomware use. For other sources you can pull in, see the [guide to free threat intelligence feeds](/guides/free-threat-intelligence-feeds).
5. **Review the thresholds each quarter.** Compare what you patched against what was later added to KEV, and adjust.

## About this guide

The signals come from CISA (KEV), FIRST (EPSS and CVSS) and the National Vulnerability Database. The tier rules are WhatCyber's own and are a judgement, not an industry standard. Corrections are welcome through the [contact page](/contact).
`;
