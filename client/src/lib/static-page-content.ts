/**
 * The words of the fixed pages (WHA-17). The React pages and the server-rendered copy both read
 * them from here, so crawlers see the same text as visitors.
 */

export type ContentItem = { text: string; href?: string; linkText?: string };
export type ContentBlock = { type: 'h2' | 'h3' | 'p'; text: string } | { type: 'ul'; items: ContentItem[] };

export const PRIVACY_BLOCKS: ContentBlock[] = [
  {"type": "h2", "text": "Introduction"},
  {"type": "p", "text": "At WhatCyber, we are committed to protecting your privacy and ensuring the security of your personal information. This Privacy Policy explains how we collect, use, disclose, and safeguard your information when you visit our website and use our cybersecurity news aggregator services."},
  {"type": "p", "text": "Please read this privacy policy carefully. If you do not agree with the terms of this privacy policy, please do not access the site or use our services."},
  {"type": "h2", "text": "Information We Collect"},
  {"type": "h3", "text": "Personal Information"},
  {"type": "p", "text": "We may collect personally identifiable information that you voluntarily provide to us when you:"},
  {"type": "ul", "items": [{"text": "Contact us via our contact form or email"}, {"text": "Subscribe to our newsletter or mailing list"}, {"text": "Participate in surveys or promotions"}]},
  {"type": "h3", "text": "Usage Data"},
  {"type": "p", "text": "We may automatically collect certain information about your device and how you interact with our website, including:"},
  {"type": "ul", "items": [{"text": "IP address"}, {"text": "Browser type and version"}, {"text": "Operating system"}, {"text": "Referring URLs"}, {"text": "Pages visited and time spent on pages"}]},
  {"type": "h3", "text": "API Keys and API Usage"},
  {"type": "p", "text": "If you create keys for the WhatCyber API, we store each key's name, scopes, creation date, expiry and when it was last used, plus a one-way hash of the key itself, never the key. We record when you accepted the API terms. For each request made with a key, we count requests per day by key, endpoint group and response status, and keep those counts for 13 months to enforce rate limits and show your usage in Settings. Our request logs hold the request time, endpoint pattern, response status, time taken and key ID, without query strings, request bodies or IP addresses, and are kept by our logging provider for a few days."},
  {"type": "h2", "text": "How We Use Your Information"},
  {"type": "p", "text": "We may use the information we collect for various purposes, including:"},
  {"type": "ul", "items": [{"text": "To provide, maintain, and improve our services"}, {"text": "To respond to your inquiries and provide customer support"}, {"text": "To send you newsletters, marketing, or promotional materials"}, {"text": "To monitor and analyze usage and trends"}, {"text": "To detect, prevent, and address technical issues"}, {"text": "To comply with legal obligations"}]},
  {"type": "h2", "text": "Third-Party Services"},
  {"type": "p", "text": "We may employ third-party companies and individuals to facilitate our services, including:"},
  {"type": "ul", "items": [{"text": "Analytics providers (e.g., Google Analytics)"}, {"text": "Email marketing platforms"}, {"text": "Form processing services (e.g., Formspree)"}]},
  {"type": "p", "text": "These third parties have access to your personal information only to perform specific tasks on our behalf and are obligated not to disclose or use it for any other purpose."},
  {"type": "h2", "text": "Data Security"},
  {"type": "p", "text": "We implement appropriate technical and organizational security measures to protect the security of your personal information. However, please note that no method of transmission over the Internet or method of electronic storage is 100% secure."},
  {"type": "h2", "text": "Your Data Protection Rights"},
  {"type": "p", "text": "Depending on your location, you may have the following rights regarding your personal information:"},
  {"type": "ul", "items": [{"text": "The right to access, update, or delete the information we have about you"}, {"text": "The right to rectification if your data is inaccurate"}, {"text": "The right to object to processing of your personal data"}, {"text": "The right to data portability in certain circumstances"}, {"text": "The right to withdraw consent where we rely on consent as the legal basis"}]},
  {"type": "h2", "text": "Changes to This Privacy Policy"},
  {"type": "p", "text": "We may update our Privacy Policy from time to time. We will notify you of any changes by posting the new Privacy Policy on this page and updating the \"Last updated\" date."},
  {"type": "h2", "text": "Contact Us"},
  {"type": "p", "text": "If you have any questions about this Privacy Policy, please contact us:"},
  {"type": "ul", "items": [{"text": "By email: contact@whatcyber.com"}, {"text": "By visiting our contact page: ", "href": "/contact", "linkText": "https://www.whatcyber.com/contact"}]},
];

export const TERMS_BLOCKS: ContentBlock[] = [
  {"type": "h2", "text": "Introduction"},
  {"type": "p", "text": "Welcome to WhatCyber. These Terms of Service (\"Terms\") govern your access to and use of our website and services, including our cybersecurity news aggregator platform."},
  {"type": "p", "text": "By accessing or using our services, you agree to be bound by these Terms and our Privacy Policy. If you do not agree to these Terms, you must not access or use our services."},
  {"type": "h2", "text": "Services Description"},
  {"type": "p", "text": "WhatCyber provides a cybersecurity news aggregator platform that collects and displays information from various cybersecurity sources. Our services are provided for informational purposes only and do not constitute professional cybersecurity advice."},
  {"type": "h2", "text": "Intellectual Property"},
  {"type": "p", "text": "The content, features, and functionality of our services are owned by WhatCyber and are protected by international copyright, trademark, patent, trade secret, and other intellectual property laws."},
  {"type": "p", "text": "Our platform aggregates content from third-party sources. All trademarks, service marks, and copyrights associated with third-party content remain the property of their respective owners."},
  {"type": "h2", "text": "User Responsibilities"},
  {"type": "p", "text": "When using our services, you agree not to:"},
  {"type": "ul", "items": [{"text": "Use the services for any illegal or unauthorized purpose"}, {"text": "Interfere with or disrupt the services or servers connected to the services"}, {"text": "Attempt to gain unauthorized access to any portion of the services"}, {"text": "Transmit any viruses or malicious code"}, {"text": "Use the services to distribute spam or unsolicited messages"}]},
  {"type": "h2", "text": "API"},
  {"type": "p", "text": "Use of the WhatCyber API is also governed by the API terms of use, which cover acceptable use, attribution, the rules of each data source and suspension of keys. You accept them when you create your first API key."},
  {"type": "ul", "items": [{"text": "API terms of use: ", "href": "/docs/terms", "linkText": "https://www.whatcyber.com/docs/terms"}]},
  {"type": "h2", "text": "Disclaimer of Warranties"},
  {"type": "p", "text": "Our services are provided \"as is\" and \"as available\" without warranties of any kind, either express or implied. We do not warrant that the services will be uninterrupted, secure, or error-free."},
  {"type": "h2", "text": "Limitation of Liability"},
  {"type": "p", "text": "To the maximum extent permitted by law, WhatCyber shall not be liable for any indirect, incidental, special, consequential, or punitive damages, or any loss of profits or revenues, whether incurred directly or indirectly."},
  {"type": "h2", "text": "Third-Party Links"},
  {"type": "p", "text": "Our services may contain links to third-party websites or services that are not owned or controlled by WhatCyber. We have no control over, and assume no responsibility for, the content, privacy policies, or practices of any third-party websites or services."},
  {"type": "h2", "text": "Changes to Terms"},
  {"type": "p", "text": "We reserve the right, at our sole discretion, to modify or replace these Terms at any time. We will provide notice of any significant changes by updating the \"Last updated\" date at the top of this page."},
  {"type": "h2", "text": "Governing Law"},
  {"type": "p", "text": "These Terms shall be governed and construed in accordance with the laws of the United States of America, without regard to its conflict of law provisions."},
  {"type": "h2", "text": "Contact Us"},
  {"type": "p", "text": "If you have any questions about these Terms of Service, please contact us:"},
  {"type": "ul", "items": [{"text": "By email: contact@whatcyber.com"}, {"text": "By visiting our contact page: ", "href": "/contact", "linkText": "https://www.whatcyber.com/contact"}]},
];

export const ABOUT = {
  "intro": "We're on a mission to make cybersecurity accessible and effective for everyone in the digital world.",
  "story": [
    "WhatCyber was born from a simple idea: cybersecurity shouldn't be complex or intimidating. In a world where digital threats are constantly evolving, we believe that staying protected should be straightforward and accessible to everyone.",
    "Founded by a security engineer who has seen firsthand how confusing and overwhelming security tools can be, we set out to create a platform that cuts through the noise and delivers clear, actionable insights.",
    "Today, WhatCyber serves as a trusted cybersecurity news aggregator, helping individuals and businesses stay informed about the latest threats and vulnerabilities without the technical jargon."
  ],
  "mission": "To empower individuals and organizations with the knowledge and tools they need to navigate the digital landscape safely and confidently.",
  "missionPoints": [
    "Demystify cybersecurity for everyone",
    "Provide real-time threat intelligence",
    "Make security accessible and actionable"
  ],
  "values": [
    {
      "title": "Transparency",
      "description": "We believe in clear communication without technical jargon or hidden agendas."
    },
    {
      "title": "Innovation",
      "description": "Constantly evolving to stay ahead of emerging threats and technologies."
    },
    {
      "title": "Accessibility",
      "description": "Making cybersecurity understandable and achievable for everyone."
    }
  ],
  "curationTitle": "Committed to Transparency",
  "curation": "Our goal is to provide a high-quality, trustworthy feed. We believe in transparency, which is why we proudly share the full list of authoritative sources we aggregate from.",
  "team": [
    {
      "name": "Achuth Chandra",
      "role": "Founder & Lead Developer"
    }
  ],
  "methodTitle": "How the data is collected and checked",
  "methodIntro": "WhatCyber does not write its own vulnerability or threat actor records. It copies them from the public sources below on a fixed schedule, keeps the source's wording and links back to the original.",
  "methodSources": [
    { "name": "CVEs", "text": "At least daily from the National Vulnerability Database (NVD) and CVE.org, with CVSS scores, affected products, weaknesses and references." },
    { "name": "CISA KEV", "text": "Daily from the CISA Known Exploited Vulnerabilities catalog, including due dates and ransomware use." },
    { "name": "EPSS scores", "text": "Daily from FIRST, after it publishes the day's scores." },
    { "name": "Threat actors", "text": "Weekly from MITRE ATT&CK groups, with aliases and techniques." },
    { "name": "Malware families", "text": "Daily from MalwareBazaar." },
    { "name": "News", "text": "At least daily from the security news feeds listed on the sources page. Each item links to the original article." }
  ],
  "methodChecks": [
    "Every sync is recorded with its time and record count. A dataset that misses its schedule is marked degraded on the public status endpoint, /api/v1/status, instead of being shown as current.",
    "Pages show the date of their latest entry, so you can see how fresh a record is.",
    "Automated tests check page titles, list paging and that every headline figure on the site matches."
  ],
  "methodCorrections": "If a record is wrong at the source, it is corrected there (NVD, CISA or MITRE) and the fix reaches WhatCyber on the next sync. If something WhatCyber wrote is wrong, or a page shows a record differently from its source, email contact@whatcyber.com with the page address and it will be fixed."
};

export const CONTACT_INTRO =
  "Have questions or feedback? We'd love to hear from you. Reach out and we'll get back to you as soon as possible.";

export const SOURCES_INTRO =
  "WhatCyber aggregates threat intelligence and cybersecurity news from 25+ trusted sources across the industry. These carefully selected feeds ensure you get comprehensive coverage of the latest threats and vulnerabilities.";
