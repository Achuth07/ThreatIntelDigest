// What a user can follow (WHA-80), shared by the server and the client. Follows are stored in the
// `subscriptions` table (migrations/023_subscriptions.sql). WHA-79 adds the `vendor` and `product`
// types to the same table; the database already accepts them.

export const FOLLOW_TYPES = ['actor', 'kev', 'topic', 'industry'] as const;
export type FollowType = (typeof FOLLOW_TYPES)[number];

/** Most follows one user can have, across all types. */
export const MAX_FOLLOWS = 100;

/** The KEV catalog as a whole, or only entries CISA marks as used in ransomware campaigns. */
export const KEV_FOLLOWS = {
  all: 'All new KEV entries',
  ransomware: 'Ransomware-linked KEV entries',
} as const;
export type KevFollow = keyof typeof KEV_FOLLOWS;

/**
 * News topics. The names match the topics offered at onboarding (users.topics), so a user's
 * onboarding choices can be suggested in Settings. Each topic matches articles whose title,
 * summary or tags contain one of its terms (case-insensitive).
 */
export const FOLLOW_TOPICS: Record<string, string[]> = {
  'Ransomware': ['ransomware'],
  'Cloud Security': ['cloud'],
  'AI & ML': ['artificial intelligence', 'machine learning', 'LLM', 'generative AI', 'AI model', 'AI agent'],
  'Network Security': ['network security', 'firewall', 'VPN', 'router'],
  'Malware': ['malware', 'trojan', 'infostealer', 'botnet', 'backdoor'],
  'Critical Infra': ['critical infrastructure', 'ICS', 'SCADA', 'OT security', 'utility', 'power grid'],
  'Privacy': ['privacy', 'GDPR', 'personal data', 'data protection'],
  'Zero Trust': ['zero trust'],
  'IoT Security': ['IoT', 'internet of things', 'smart device'],
  'Threat Intelligence': ['threat intelligence', 'threat actor', 'APT'],
};

/**
 * Industries, as tagged on articles (articles.targeted_industries). Must match the names in
 * extractTargetedIndustries in api/index.ts; tests/unit/follows.test.ts checks that it does.
 */
export const FOLLOW_INDUSTRIES = [
  'Education', 'Energy', 'Finance', 'Government', 'Healthcare', 'Manufacturing', 'Retail', 'Technology', 'Telecom', 'Transport',
] as const;

export interface Follow {
  id: string;
  type: FollowType;
  target: string;
  /** What to show: the actor's name, the KEV option, or the topic or industry itself. */
  label: string;
  createdAt: string;
}

export type FollowCheck = { ok: true; type: FollowType; target: string } | { ok: false; message: string };

const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/**
 * Checks and normalises a follow request. Actor slugs are checked against the database
 * separately; everything else must be one of the fixed options above.
 */
export function checkFollow(type: unknown, target: unknown): FollowCheck {
  if (typeof type !== 'string' || !(FOLLOW_TYPES as readonly string[]).includes(type)) {
    return { ok: false, message: `type must be one of: ${FOLLOW_TYPES.join(', ')}.` };
  }
  if (typeof target !== 'string' || !target.trim()) return { ok: false, message: 'target is required.' };
  const value = target.trim();
  switch (type as FollowType) {
    case 'actor':
      return SLUG.test(value) && value.length <= 100 ? { ok: true, type: 'actor', target: value } : { ok: false, message: 'target must be a threat actor slug.' };
    case 'kev':
      return value in KEV_FOLLOWS ? { ok: true, type: 'kev', target: value } : { ok: false, message: `target must be one of: ${Object.keys(KEV_FOLLOWS).join(', ')}.` };
    case 'topic': {
      const topic = Object.keys(FOLLOW_TOPICS).find((name) => name.toLowerCase() === value.toLowerCase());
      return topic ? { ok: true, type: 'topic', target: topic } : { ok: false, message: 'target must be one of the listed topics.' };
    }
    case 'industry': {
      const industry = FOLLOW_INDUSTRIES.find((name) => name.toLowerCase() === value.toLowerCase());
      return industry ? { ok: true, type: 'industry', target: industry } : { ok: false, message: 'target must be one of the listed industries.' };
    }
  }
}

/** Label for a follow whose type has a fixed set of options. Actors are labelled from the database. */
export function fixedLabel(type: FollowType, target: string): string {
  if (type === 'kev') return KEV_FOLLOWS[target as KevFollow] ?? target;
  return target;
}
