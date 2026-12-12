/**
 * Text of the ransomware groups hub (WHA-20): intro, the rule, FAQ and page meta. One source for the page,
 * the server-rendered copy (server/services/page-body.ts) and the FAQPage structured data.
 * Keep this file free of React and browser APIs, the server uses it too.
 */

export const RANSOMWARE_PATH = '/ransomware-groups';

export const RANSOMWARE_META = {
  title: 'Ransomware Groups: Gangs, Families and Exploited CVEs | WhatCyber',
  description:
    'Ransomware groups tracked by MITRE ATT&CK, with the ransomware families each one uses, the vulnerabilities linked to it and how many CISA KEV entries are known to be used in ransomware attacks.',
  keywords: 'ransomware groups, ransomware gangs, ransomware families, ransomware vulnerabilities, CISA KEV ransomware, Akira, Qilin, Play, BlackByte',
};

export const RANSOMWARE_ANSWER =
  "A ransomware group is a criminal crew that encrypts a victim's files and demands payment, and usually steals the data first so it can also threaten to publish it. This page lists the groups that MITRE ATT&CK links to a ransomware family, with the families each one uses, the exploited vulnerabilities tied to it, and how much of the CISA KEV catalog is known to be used in ransomware campaigns.";

export const RANSOMWARE_RULE =
  'A group is listed when MITRE ATT&CK links it to at least one ransomware family, such as Akira, Conti or Qilin. Only software that MITRE describes as ransomware counts. Loaders, infostealers, wipers and tools that merely appear in ransomware attacks do not, so a group is not listed just because it was seen alongside ransomware. Groups that MITRE or public reporting ties to a state, such as Lazarus Group or Sandworm Team, are shown in their own section because their ransomware, or ransomware-like malware, was not necessarily used for profit.';

export const RANSOMWARE_FAQ: { question: string; answer: string }[] = [
  {
    question: 'What is a ransomware group?',
    answer:
      "A ransomware group is a criminal crew that breaks into a network, encrypts files so the owner cannot use them, and demands a ransom to restore them. Most groups also copy data out first and threaten to publish it, which is called double extortion. Many run a ransomware-as-a-service operation: the core team builds the ransomware and the payment site, and affiliates carry out the intrusions in return for a share of the ransom.",
  },
  {
    question: 'How does WhatCyber decide which groups are listed?',
    answer:
      'A group is listed when MITRE ATT&CK links it to a ransomware family. We keep an explicit list of the ATT&CK software entries that MITRE describes as ransomware, and a group qualifies if it is linked to any of them. Loaders, infostealers, wipers and tools that are only used alongside ransomware are not on that list, so espionage groups that happen to use a tool such as Rclone are not counted.',
  },
  {
    question: 'Why are some groups, such as Lazarus Group and Sandworm Team, in a separate section?',
    answer:
      'MITRE or public reporting ties these groups to a state. Their malware includes ransomware such as WannaCry and Prestige. Some of it carries a ransom note, but it has also been used in destructive or disruptive attacks, so its purpose was not necessarily profit. Mixing them in with criminal gangs would give a misleading picture of who is behind most ransomware, so they are shown apart.',
  },
  {
    question: 'Why is a group I know about missing?',
    answer:
      'The list follows MITRE ATT&CK, which tracks a limited number of groups and can lag behind gangs that have only just appeared or have rebranded. A group appears here only after MITRE has added it and linked it to a ransomware family. If MITRE lists a ransomware family without naming the group behind it, no group is shown for that family.',
  },
  {
    question: 'What does known ransomware campaign use mean in the CISA KEV catalog?',
    answer:
      'CISA marks a KEV entry as Known when it is aware that the vulnerability has been used in ransomware campaigns. Unknown means CISA has no such information, which does not mean the flaw is safe to leave unpatched. The counts on this page come from that field, so they show vulnerabilities CISA knows ransomware gangs have used, not all that they could use.',
  },
  {
    question: 'Which vulnerabilities do ransomware groups exploit?',
    answer:
      'The groups on this page are linked to specific CVEs, shown on each profile, and the KEV section lists the vendors with the most entries marked as used in ransomware campaigns. To see which of those affect the software you run, use the KEV exposure checker. Stolen or weak credentials on remote access services are also a common way in, and they do not appear in vulnerability lists.',
  },
  {
    question: 'Does being on this list mean a group is active today?',
    answer:
      'No. MITRE ATT&CK includes groups that have gone quiet, been disrupted or rebranded. Each profile gives MITRE\'s start date and shows recent news that names the group, which is a better guide to current activity than whether the group is listed.',
  },
];
