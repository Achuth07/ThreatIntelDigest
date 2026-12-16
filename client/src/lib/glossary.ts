/**
 * The cybersecurity glossary (WHA-25): /glossary and /glossary/:slug. One source for the pages the
 * visitor sees, the server-rendered copy and the structured data. Keep this file free of React and
 * browser APIs, the server uses it too.
 *
 * `definition` answers "what is X" in its first two sentences.
 */

export const GLOSSARY_PATH = '/glossary';
export const termPath = (slug: string) => `${GLOSSARY_PATH}/${slug}`;

export const GLOSSARY_INTRO =
  'Plain definitions of the vulnerability, attack and threat intelligence terms used across WhatCyber. Each one says what the term means, why it matters and where to see it in live data.';

export type GlossaryTopic = 'Vulnerability data' | 'Weaknesses and attacks' | 'Threats and defence';
export const GLOSSARY_TOPICS: GlossaryTopic[] = ['Vulnerability data', 'Weaknesses and attacks', 'Threats and defence'];

export interface GlossaryTerm {
  slug: string;
  /** Short name, used in lists and links. */
  term: string;
  /** Page heading and title, when it differs from the short name. */
  heading?: string;
  topic: GlossaryTopic;
  definition: string;
  why: string;
  details: string[];
  /** Pages with live data about this term. */
  links: { label: string; href: string }[];
  related: string[];
}

export const GLOSSARY: GlossaryTerm[] = [
  {
    slug: 'cve',
    term: 'CVE',
    heading: 'CVE (Common Vulnerabilities and Exposures)',
    topic: 'Vulnerability data',
    definition:
      'A CVE is a public identifier for one specific security vulnerability, written as CVE-year-number, such as CVE-2021-44228. The CVE Program gives each flaw one ID so that vendors, researchers and security tools can all refer to the same thing.',
    why: 'Without a shared ID, the same flaw would have a different name in every advisory and scanner. The CVE ID is what lets you check whether a patch, an alert and a news story are about the same problem.',
    details: [
      'The program is run by MITRE with funding from CISA. IDs are assigned by CVE Numbering Authorities (CNAs), which include many software vendors.',
      'A CVE record describes the flaw and the affected product. Severity scores and other analysis are added by sources such as the National Vulnerability Database. The year in the ID is when the number was reserved or the flaw made public, not necessarily when it was introduced.',
    ],
    links: [
      { label: 'Latest CVEs', href: '/cve' },
      { label: 'CVE-2021-44228 (Log4Shell)', href: '/cve/CVE-2021-44228' },
    ],
    related: ['nvd', 'cvss', 'cwe', 'kev'],
  },
  {
    slug: 'cvss',
    term: 'CVSS',
    heading: 'CVSS (Common Vulnerability Scoring System)',
    topic: 'Vulnerability data',
    definition:
      'CVSS is a standard for scoring how severe a vulnerability is, from 0.0 to 10.0. The score is calculated from facts about the flaw, such as whether it can be attacked over a network, whether it needs a login and what damage it can do.',
    why: 'CVSS gives teams a common way to compare flaws. It measures severity, not the chance of an attack, so a high score alone does not mean a flaw is being exploited.',
    details: [
      'The standard is maintained by FIRST. Versions 3.1 and 4.0 are both in use.',
      'Scores map to ratings: 0.1 to 3.9 is Low, 4.0 to 6.9 Medium, 7.0 to 8.9 High and 9.0 to 10.0 Critical. The vector string beside a score records each choice behind it.',
    ],
    links: [
      { label: 'CVSS calculator', href: '/tools/cvss-calculator' },
      { label: 'CVE prioritiser', href: '/tools/cve-prioritiser' },
    ],
    related: ['epss', 'kev', 'ssvc', 'cve'],
  },
  {
    slug: 'epss',
    term: 'EPSS',
    heading: 'EPSS (Exploit Prediction Scoring System)',
    topic: 'Vulnerability data',
    definition:
      'EPSS is a score that estimates the probability that a published CVE will be exploited in the next 30 days. It runs from 0 to 1 (often shown as a percentage) and is recalculated daily.',
    why: 'Most published vulnerabilities are never exploited. EPSS helps you put the ones that are likely to be attacked ahead of those that only look severe on paper.',
    details: [
      'FIRST publishes EPSS. Its model learns from observed exploitation activity and features of each CVE, such as public exploit code.',
      'EPSS is a forecast and CVSS is a severity rating, so they answer different questions. A CVE can be Critical with a very low EPSS score, and the reverse.',
    ],
    links: [
      { label: 'CVE prioritiser: rank CVEs by KEV, EPSS and CVSS', href: '/tools/cve-prioritiser' },
      { label: 'Latest CVEs', href: '/cve' },
      { label: 'Guide: prioritise patching with KEV, EPSS and CVSS', href: '/guides/prioritise-patching-kev-epss-cvss' },
    ],
    related: ['cvss', 'kev', 'ssvc'],
  },
  {
    slug: 'kev',
    term: 'CISA KEV',
    heading: 'CISA KEV (Known Exploited Vulnerabilities)',
    topic: 'Vulnerability data',
    definition:
      "The CISA KEV catalog is the US Cybersecurity and Infrastructure Security Agency's list of vulnerabilities confirmed to be exploited in real attacks. Each entry is a CVE with a required action and a due date for US federal agencies.",
    why: 'A KEV listing means attackers are using the flaw, not that they might. That makes the catalog a practical list of what to patch first, for any organization.',
    details: [
      'CISA created the catalog in November 2021 under Binding Operational Directive 22-01. A flaw is added when it has a CVE ID, there is reliable evidence of exploitation and there is a way to fix or mitigate it.',
      'The catalog is not a list of every exploited flaw, so a CVE missing from it is not proven safe.',
    ],
    links: [
      { label: 'CISA KEV catalog', href: '/cisa-kev' },
      { label: 'Monthly KEV reports', href: '/reports/kev' },
      { label: 'KEV exposure checker', href: '/tools/kev-exposure-checker' },
    ],
    related: ['cve', 'epss', 'zero-day', 'ransomware'],
  },
  {
    slug: 'ssvc',
    term: 'SSVC',
    heading: 'SSVC (Stakeholder-Specific Vulnerability Categorization)',
    topic: 'Vulnerability data',
    definition:
      'SSVC is a way of deciding what to do about a vulnerability by following a decision tree instead of calculating a score. The answer is an action, which in the CISA version is Track, Track*, Attend or Act.',
    why: 'A score still leaves you to decide what it means. SSVC asks about your situation and ends with a decision you can put on a schedule.',
    details: [
      'It was developed at the Software Engineering Institute at Carnegie Mellon University, and CISA adapted it.',
      "CISA's tree looks at whether the flaw is being exploited, whether attacks can be automated, how much control an attacker gains and what the affected system means to the organization's mission and to public well-being.",
    ],
    links: [
      { label: 'CVE prioritiser', href: '/tools/cve-prioritiser' },
      { label: 'CISA KEV catalog', href: '/cisa-kev' },
    ],
    related: ['cvss', 'epss', 'kev'],
  },
  {
    slug: 'cwe',
    term: 'CWE',
    heading: 'CWE (Common Weakness Enumeration)',
    topic: 'Vulnerability data',
    definition:
      'CWE is a catalog of the types of mistakes in software and hardware that lead to vulnerabilities. A CWE names the kind of flaw, such as cross-site scripting (CWE-79), while a CVE names one instance of a flaw in one product.',
    why: 'Fixing one CVE closes one hole. Knowing the weakness behind many CVEs shows developers which habits to change so that new holes stop appearing.',
    details: [
      'MITRE maintains the list and publishes a yearly Top 25 of the most dangerous weaknesses.',
      'CWE entries form a hierarchy, from broad classes down to precise variants, and a CVE may be mapped to more than one.',
    ],
    links: [
      { label: 'Most common weaknesses', href: '/cwe' },
      { label: 'CWE-79: cross-site scripting', href: '/cwe/CWE-79' },
    ],
    related: ['cve', 'sql-injection', 'cross-site-scripting', 'buffer-overflow'],
  },
  {
    slug: 'nvd',
    term: 'NVD',
    heading: 'NVD (National Vulnerability Database)',
    topic: 'Vulnerability data',
    definition:
      'The National Vulnerability Database is the US government database of CVE records, run by the National Institute of Standards and Technology (NIST). It adds analysis to CVEs, such as CVSS scores, weakness types and lists of affected products.',
    why: 'Many scanners and security tools draw on NVD data. Its analysis can lag behind publication, so a new CVE may appear there without a score for a while.',
    details: [
      'The CVE Program assigns the ID and publishes the record. NVD then enriches it. They are separate programs.',
      'When NVD has not yet scored a flaw, the vendor or another CNA often supplies its own score.',
    ],
    links: [
      { label: 'Latest CVEs', href: '/cve' },
      { label: 'Data sources WhatCyber uses', href: '/sources' },
    ],
    related: ['cve', 'cvss', 'cpe', 'cwe'],
  },
  {
    slug: 'cpe',
    term: 'CPE',
    heading: 'CPE (Common Platform Enumeration)',
    topic: 'Vulnerability data',
    definition:
      'CPE is a standard way of naming software, operating systems and hardware so that machines can match them exactly. A CPE name records the type of product, its vendor, product name and version.',
    why: 'CPE names are how a vulnerability record says which products and versions are affected. Matching them against your inventory shows which CVEs apply to you.',
    details: [
      'A name looks like cpe:2.3:a:apache:log4j:2.14.1 followed by further fields. The letter after 2.3 is a for application, o for operating system or h for hardware.',
      'The same product can be named inconsistently across records, so matching on CPE alone can miss entries.',
    ],
    links: [
      { label: 'Vulnerabilities by vendor', href: '/vendors' },
      { label: 'KEV exposure checker', href: '/tools/kev-exposure-checker' },
    ],
    related: ['cve', 'nvd'],
  },
  {
    slug: 'zero-day',
    term: 'Zero-day',
    heading: 'Zero-day vulnerability',
    topic: 'Weaknesses and attacks',
    definition:
      'A zero-day is a vulnerability that is exploited, or publicly known, before the vendor has released a fix. The name means the defender has had zero days to patch.',
    why: 'Patching cannot protect you from a flaw that has no patch. Until one arrives, the options are mitigations, limiting exposure and watching for signs of attack.',
    details: [
      'A zero-day exploit is the code or method that takes advantage of the flaw, and a zero-day attack is its use.',
      'Once a fix exists the flaw is no longer a zero-day, but it remains dangerous on every system that has not been updated.',
    ],
    links: [
      { label: 'CISA KEV catalog', href: '/cisa-kev' },
      { label: 'Latest security news', href: '/threatfeed' },
    ],
    related: ['exploit', 'kev', 'cve'],
  },
  {
    slug: 'exploit',
    term: 'Exploit',
    topic: 'Weaknesses and attacks',
    definition:
      'An exploit is code or a technique that takes advantage of a vulnerability to make a system do something it should not. A proof of concept (PoC) is a demonstration that the flaw can be exploited, which may or may not work as a real attack.',
    why: 'A working public exploit lowers the skill an attack needs. Its appearance is a good reason to move a patch up the list.',
    details: [
      'Exploits are often chained: one gets a foothold, another raises privileges.',
      'A published exploit does not by itself mean attackers are using it. Confirmed use is what the CISA KEV catalog records.',
    ],
    links: [
      { label: 'CISA KEV catalog', href: '/cisa-kev' },
      { label: 'CVE prioritiser', href: '/tools/cve-prioritiser' },
    ],
    related: ['zero-day', 'remote-code-execution', 'epss'],
  },
  {
    slug: 'remote-code-execution',
    term: 'Remote code execution',
    heading: 'Remote code execution (RCE)',
    topic: 'Weaknesses and attacks',
    definition:
      'Remote code execution is a vulnerability that lets an attacker run their own code on a system from somewhere else, typically across a network. It is among the most serious outcomes a flaw can have.',
    why: 'Code running on your server can read data, install malware and move to other machines. An RCE that needs no login on an internet-facing service is usually an emergency.',
    details: [
      'RCE describes the result, not the mistake. It can come from injection, unsafe deserialization or memory errors, among others.',
      'Log4Shell (CVE-2021-44228) is a well-known example: a crafted string written to a log could make the server load and run code.',
    ],
    links: [
      { label: 'CVE-2021-44228 (Log4Shell)', href: '/cve/CVE-2021-44228' },
      { label: 'CWE-94: code injection', href: '/cwe/CWE-94' },
    ],
    related: ['exploit', 'deserialization', 'buffer-overflow', 'privilege-escalation'],
  },
  {
    slug: 'privilege-escalation',
    term: 'Privilege escalation',
    topic: 'Weaknesses and attacks',
    definition:
      'Privilege escalation is gaining more access than you were given, such as an ordinary user becoming an administrator. It can also mean acting as another user with the same level of access.',
    why: 'Attackers often start with a low-level account. Escalation is what turns that small foothold into control of a machine or a network.',
    details: [
      'Vertical escalation moves up to a more powerful role. Horizontal escalation reaches another account at the same level.',
      'Causes include software flaws, weak file or service permissions and reused administrator passwords. In MITRE ATT&CK it is one of the tactics.',
    ],
    links: [
      { label: 'CWE-269: improper privilege management', href: '/cwe/CWE-269' },
      { label: 'Threat actor profiles', href: '/threat-actors' },
    ],
    related: ['lateral-movement', 'authentication-bypass', 'kerberoasting'],
  },
  {
    slug: 'sql-injection',
    term: 'SQL injection',
    topic: 'Weaknesses and attacks',
    definition:
      "SQL injection is a flaw that lets an attacker change a database query by putting SQL into an input the application trusts. It can expose, alter or delete data the user was never meant to reach.",
    why: 'Databases hold the information attackers want most. The flaw has been known for decades and still appears in new software.',
    details: [
      'It happens when an application builds a query by gluing user input into the text of the statement.',
      'Parameterized queries are the main defence, because they keep data separate from the command. CVE-2023-34362 in MOVEit Transfer is a well-known example used in mass data theft.',
    ],
    links: [
      { label: 'CWE-89: SQL injection', href: '/cwe/CWE-89' },
      { label: 'CVE-2023-34362 (MOVEit Transfer)', href: '/cve/CVE-2023-34362' },
    ],
    related: ['cross-site-scripting', 'cwe', 'remote-code-execution'],
  },
  {
    slug: 'cross-site-scripting',
    term: 'Cross-site scripting',
    heading: 'Cross-site scripting (XSS)',
    topic: 'Weaknesses and attacks',
    definition:
      "Cross-site scripting is a flaw that lets an attacker run their own script in another person's browser, inside a site that person trusts. The script acts with the visitor's access to that site.",
    why: "It can steal session data, change what a page shows or perform actions as the user. If the user is an administrator, the damage can reach the whole application.",
    details: [
      'Stored XSS is saved on the server and served to visitors. Reflected XSS comes back from a crafted link. DOM-based XSS happens entirely in the page’s own script.',
      'Encoding output for the context it appears in is the main defence. A Content Security Policy limits what an injected script can do.',
    ],
    links: [{ label: 'CWE-79: cross-site scripting', href: '/cwe/CWE-79' }],
    related: ['sql-injection', 'cwe'],
  },
  {
    slug: 'buffer-overflow',
    term: 'Buffer overflow',
    topic: 'Weaknesses and attacks',
    definition:
      'A buffer overflow happens when a program writes more data into a block of memory than the block can hold. The extra data overwrites neighbouring memory, which can crash the program or let an attacker take control of it.',
    why: 'Memory errors in network services, browsers and operating system kernels can lead to remote code execution or privilege escalation.',
    details: [
      'It mostly affects code written in languages such as C and C++ that do not check bounds automatically.',
      'Memory-safe languages prevent most cases. Protections such as address space layout randomization make exploitation harder without removing the bug.',
    ],
    links: [
      { label: 'CWE-787: out-of-bounds write', href: '/cwe/CWE-787' },
      { label: 'CWE-120: classic buffer overflow', href: '/cwe/CWE-120' },
    ],
    related: ['remote-code-execution', 'cwe', 'exploit'],
  },
  {
    slug: 'deserialization',
    term: 'Insecure deserialization',
    topic: 'Weaknesses and attacks',
    definition:
      'Insecure deserialization is a flaw where an application rebuilds objects from data that an attacker can control. The crafted data can make the application run code or change its logic.',
    why: 'In frameworks that support it, this often leads straight to remote code execution, sometimes before any login is checked.',
    details: [
      'Serialization turns an object into bytes or text so it can be stored or sent. Deserialization turns it back.',
      'The safest fix is not to deserialize untrusted data into arbitrary objects: use a plain data format and allow only expected types.',
    ],
    links: [{ label: 'CWE-502: deserialization of untrusted data', href: '/cwe/CWE-502' }],
    related: ['remote-code-execution', 'cwe'],
  },
  {
    slug: 'path-traversal',
    term: 'Path traversal',
    topic: 'Weaknesses and attacks',
    definition:
      'Path traversal is a flaw that lets an attacker reach files outside the folder an application meant to expose. It often uses sequences such as ../ to climb up the directory tree.',
    why: 'It can reveal configuration files, passwords and keys. Where the application also writes files, it can let an attacker place code on the server.',
    details: [
      'It happens when a file name supplied by the user is joined to a path without being checked.',
      'Resolve the full path and confirm it is still inside the allowed folder, or avoid taking file names from users at all.',
    ],
    links: [{ label: 'CWE-22: path traversal', href: '/cwe/CWE-22' }],
    related: ['ssrf', 'cwe'],
  },
  {
    slug: 'ssrf',
    term: 'SSRF',
    heading: 'SSRF (Server-side request forgery)',
    topic: 'Weaknesses and attacks',
    definition:
      "Server-side request forgery is a flaw that lets an attacker make a server send requests to addresses of the attacker's choosing. The requests come from the server, so they can reach systems the attacker cannot reach directly.",
    why: 'It is a way past the network boundary, to internal services and, in cloud environments, to metadata endpoints that hand out credentials.',
    details: [
      'It often appears in features that fetch a URL, such as link previews, imports and webhooks.',
      'Allow only known destinations, block requests to private and link-local addresses, and check again after redirects.',
    ],
    links: [{ label: 'CWE-918: server-side request forgery', href: '/cwe/CWE-918' }],
    related: ['path-traversal', 'lateral-movement', 'cwe'],
  },
  {
    slug: 'authentication-bypass',
    term: 'Authentication bypass',
    topic: 'Weaknesses and attacks',
    definition:
      'An authentication bypass is a flaw that lets someone into a system without proving who they are. The attacker gets past the login rather than guessing the password.',
    why: 'On VPNs, firewalls and management consoles, a bypass can hand over the device that protects everything behind it.',
    details: [
      'Causes include a check that is missing on one route, trust in a value the client can forge and mistakes in how tokens are validated.',
      'Restricting management interfaces to trusted networks limits who can try.',
    ],
    links: [
      { label: 'CWE-287: improper authentication', href: '/cwe/CWE-287' },
      { label: 'CWE-306: missing authentication for a critical function', href: '/cwe/CWE-306' },
    ],
    related: ['privilege-escalation', 'remote-code-execution'],
  },
  {
    slug: 'kerberoasting',
    term: 'Kerberoasting',
    topic: 'Weaknesses and attacks',
    definition:
      "Kerberoasting is an attack on Active Directory in which a user requests a Kerberos service ticket and then cracks it offline to recover the service account's password. It needs only an ordinary domain account to start.",
    why: 'Service accounts often have weak, old passwords and broad rights. The cracking happens on the attacker’s own machine, so failed guesses never show up in your logs.',
    details: [
      'Part of a service ticket is encrypted with a key derived from the password of the account that runs the service. Any domain user can ask for a ticket for any account that has a service principal name (SPN). MITRE ATT&CK lists the technique as T1558.003.',
      'To defend against it, use group managed service accounts or long random passwords, require AES instead of RC4, give service accounts only the rights they need, and watch for unusual volumes of ticket requests (Windows event 4769), especially with RC4 encryption.',
    ],
    links: [
      { label: 'Threat actor profiles and their techniques', href: '/threat-actors' },
      { label: 'Latest security news', href: '/threatfeed' },
    ],
    related: ['privilege-escalation', 'lateral-movement', 'mitre-attack'],
  },
  {
    slug: 'phishing',
    term: 'Phishing',
    topic: 'Weaknesses and attacks',
    definition:
      'Phishing is tricking a person into giving up information or running something harmful by posing as someone they trust. It usually arrives by email, but also by text message, phone or chat.',
    why: 'It gets around technical defences by going to the person. It is one of the most common ways attackers first get into an organization.',
    details: [
      'Spear phishing is aimed at a chosen person or group. Business email compromise impersonates a colleague or supplier to redirect money.',
      'Phishing-resistant sign-in such as passkeys or security keys stops stolen passwords and one-time codes from being enough.',
    ],
    links: [
      { label: 'Latest security news', href: '/threatfeed' },
      { label: 'Threat actor profiles', href: '/threat-actors' },
    ],
    related: ['ransomware', 'mitre-attack', 'threat-actor'],
  },
  {
    slug: 'supply-chain-attack',
    term: 'Supply chain attack',
    topic: 'Weaknesses and attacks',
    definition:
      'A supply chain attack reaches its targets by compromising something they already trust, such as a software library, an update channel or a service provider. One break-in can affect every customer downstream.',
    why: 'The malicious code arrives through a normal update or dependency, so ordinary trust works against you.',
    details: [
      'Examples include tampered build systems, stolen package maintainer accounts and backdoors added to open source projects, such as the one found in XZ Utils in 2024 (CVE-2024-3094).',
      'Knowing what your software is made of (a software bill of materials), pinning versions and limiting what build systems can access all reduce the risk.',
    ],
    links: [
      { label: 'CVE-2024-3094 (XZ Utils backdoor)', href: '/cve/CVE-2024-3094' },
      { label: 'Latest security news', href: '/threatfeed' },
    ],
    related: ['threat-actor', 'apt', 'ioc'],
  },
  {
    slug: 'ransomware',
    term: 'Ransomware',
    topic: 'Threats and defence',
    definition:
      'Ransomware is malware that encrypts files or systems and demands payment to restore them. Many groups also steal data first and threaten to publish it, which is called double extortion.',
    why: 'An attack can stop a business for days or weeks, and backups alone do not undo stolen data.',
    details: [
      'Many operations work as a service: the developers supply the malware and affiliates carry out the intrusions for a share of the payment.',
      'Common ways in are stolen credentials, phishing and unpatched internet-facing software. CISA marks the KEV entries known to be used in ransomware campaigns.',
    ],
    links: [
      { label: 'Ransomware groups', href: '/ransomware-groups' },
      { label: 'CISA KEV catalog', href: '/cisa-kev' },
    ],
    related: ['phishing', 'lateral-movement', 'kev', 'threat-actor'],
  },
  {
    slug: 'threat-actor',
    term: 'Threat actor',
    topic: 'Threats and defence',
    definition:
      'A threat actor is a person or group that carries out, or intends to carry out, attacks on computer systems. The term covers criminals, state-backed teams, hacktivists and insiders.',
    why: 'Knowing who tends to target your sector, and how, helps you choose which defences to build first.',
    details: [
      'Different vendors often give the same group different names, so profiles list aliases.',
      'Attribution is a judgement made from evidence such as tools, infrastructure and behaviour, and it can be wrong.',
    ],
    links: [
      { label: 'Threat actor profiles', href: '/threat-actors' },
      { label: 'Ransomware groups', href: '/ransomware-groups' },
    ],
    related: ['apt', 'ttps', 'mitre-attack'],
  },
  {
    slug: 'apt',
    term: 'APT',
    heading: 'APT (Advanced persistent threat)',
    topic: 'Threats and defence',
    definition:
      'An advanced persistent threat is a well-resourced attacker, usually linked to a state, that gets into a chosen target and stays there over a long period. The goal is more often espionage or disruption than quick money.',
    why: 'These groups adapt when blocked and try to stay unnoticed, so defence has to include detecting activity inside the network, not only keeping people out.',
    details: [
      'Numbered names such as APT29 are one vendor naming style. Others use animals or weather terms for the same kinds of groups.',
      'Advanced does not mean every step is sophisticated. Many intrusions begin with phishing or an unpatched server.',
    ],
    links: [
      { label: 'APT29 profile', href: '/threat-actors/apt29' },
      { label: 'All threat actor profiles', href: '/threat-actors' },
    ],
    related: ['threat-actor', 'ttps', 'lateral-movement'],
  },
  {
    slug: 'ttps',
    term: 'TTPs',
    heading: 'TTPs (Tactics, techniques and procedures)',
    topic: 'Threats and defence',
    definition:
      'TTPs describe how an attacker operates: tactics are the goals, techniques are the methods used to reach them, and procedures are the specific way a group carries a method out. Together they are a profile of behaviour.',
    why: 'Addresses and file hashes are cheap for an attacker to change. Habits are much harder to change, so detections built on behaviour last longer.',
    details: [
      'For example, gaining credentials is a tactic, Kerberoasting is a technique, and the exact tool and commands a group uses are its procedure.',
      'MITRE ATT&CK is the most widely used catalog for describing tactics and techniques.',
    ],
    links: [{ label: 'Threat actor profiles and their techniques', href: '/threat-actors' }],
    related: ['mitre-attack', 'ioc', 'threat-actor'],
  },
  {
    slug: 'mitre-attack',
    term: 'MITRE ATT&CK',
    topic: 'Threats and defence',
    definition:
      'MITRE ATT&CK is a public knowledge base of the tactics and techniques attackers use, built from observed real-world activity. Tactics are the attacker’s goals, such as initial access, and techniques are the ways of achieving them, each with an ID such as T1566 for phishing.',
    why: 'It gives defenders, vendors and researchers one vocabulary. You can map your detections against it and see which behaviours you would miss.',
    details: [
      'MITRE publishes matrices for enterprise, mobile and industrial control systems, and also catalogs the groups and software that use each technique.',
      'ATT&CK is a reference, not a checklist: covering every technique equally is neither possible nor useful.',
    ],
    links: [
      { label: 'Threat actor profiles mapped to ATT&CK', href: '/threat-actors' },
      { label: 'Ransomware groups', href: '/ransomware-groups' },
    ],
    related: ['ttps', 'threat-actor', 'kerberoasting'],
  },
  {
    slug: 'ioc',
    term: 'IOC',
    heading: 'IOC (Indicator of compromise)',
    topic: 'Threats and defence',
    definition:
      'An indicator of compromise is a piece of evidence that a system may have been attacked, such as a malicious IP address, domain, file hash or unusual registry entry. Security tools search logs and machines for them.',
    why: 'Indicators shared after one incident let others check quickly whether the same attacker has been in their network.',
    details: [
      'They lose value fast, because attackers change infrastructure and rebuild files.',
      'Finding none does not prove a system is clean. Behaviour-based detection using TTPs covers what a list of indicators misses.',
    ],
    links: [{ label: 'Latest security news', href: '/threatfeed' }],
    related: ['ttps', 'threat-intelligence', 'apt'],
  },
  {
    slug: 'threat-intelligence',
    term: 'Threat intelligence',
    topic: 'Threats and defence',
    definition:
      'Threat intelligence is information about attackers, their methods and their targets that has been checked and put into context so that someone can act on it. A raw list of data becomes intelligence when it helps you make a decision.',
    why: 'It tells a team which vulnerabilities, techniques and groups matter to them now, so limited time goes to real risks.',
    details: [
      'Strategic intelligence informs leadership, operational intelligence describes campaigns, and tactical intelligence supplies techniques and indicators for detection.',
      'Sources include government catalogs, vendor advisories, security research, news and your own incident data.',
    ],
    links: [
      { label: 'Latest security news', href: '/threatfeed' },
      { label: 'RSS and JSON feeds', href: '/feeds' },
      { label: 'Threat actor profiles', href: '/threat-actors' },
      { label: 'Guide: free threat intelligence feeds compared', href: '/guides/free-threat-intelligence-feeds' },
    ],
    related: ['ioc', 'ttps', 'kev'],
  },
  {
    slug: 'lateral-movement',
    term: 'Lateral movement',
    topic: 'Threats and defence',
    definition:
      'Lateral movement is how an attacker travels from the first compromised machine to others in the same network. It usually relies on stolen credentials and ordinary administration tools.',
    why: 'The first machine is rarely the target. Stopping movement keeps one compromised laptop from becoming a company-wide incident.',
    details: [
      'Because it uses legitimate features such as remote desktop and file shares, it can look like normal administration.',
      'Network segmentation, separate administrator accounts and monitoring of unusual logins make it harder and easier to spot.',
    ],
    links: [
      { label: 'Threat actor profiles and their techniques', href: '/threat-actors' },
      { label: 'Ransomware groups', href: '/ransomware-groups' },
    ],
    related: ['privilege-escalation', 'kerberoasting', 'ransomware'],
  },
];

export const findTerm = (slug: string) => GLOSSARY.find((t) => t.slug === slug) ?? null;

export const termHeading = (t: GlossaryTerm) => t.heading ?? t.term;

/** The first sentence, short enough for a meta description. */
function summary(text: string): string {
  const first = text.split(/(?<=\.)\s+/)[0];
  if (first.length <= 160) return first;
  return `${first.slice(0, 157).replace(/\s+\S*$/, '')}...`;
}

export const termMeta = (t: GlossaryTerm) => ({
  title: `What is ${t.term}? Definition and why it matters | WhatCyber`,
  description: summary(t.definition),
});
