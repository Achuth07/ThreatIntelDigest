// What a user can follow (WHA-80, WHA-79), shared by the server and the client. Follows are stored
// in the `subscriptions` table (migrations/023_subscriptions.sql). Vendor and product follows store
// the catalog id (vendors.id, products.id) as the target, because catalog slugs keep CPE escapes
// such as `joomla\!` and can contain slashes.

export const FOLLOW_TYPES = ['actor', 'kev', 'topic', 'industry', 'vendor', 'product'] as const;
export type FollowType = (typeof FOLLOW_TYPES)[number];
/** Follows of catalog technology: they match CVEs exactly, through the vendor and product catalog. */
export const TECH_TYPES = ['vendor', 'product'] as const;
export const isTech = (type: FollowType) => (TECH_TYPES as readonly string[]).includes(type);

/**
 * Limits per plan (WHA-79, WHA-83, WHA-87): follows across all of a user's projects; projects per
 * organization; team organizations a user can create; members per organization. Everyone is on
 * `free` until there are paid plans; extra technology follows can then be sold the way OpenCVE
 * sells extra subscriptions, and bigger teams the way it sells organization seats.
 */
export const FOLLOW_PLANS = {
  free: { total: 100, technology: 50, projects: 5, organizations: 3, members: 10, automations: 10, automationGroups: 3 },
} as const;
export type FollowPlan = keyof typeof FOLLOW_PLANS;
export const DEFAULT_PLAN: FollowPlan = 'free';

/** Most follows one user on the default plan can have, across all types. */
export const MAX_FOLLOWS = FOLLOW_PLANS[DEFAULT_PLAN].total;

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
  /** What to show: the actor's name, the KEV option, the topic or industry, or the vendor or product. */
  label: string;
  /** Catalog slugs, for vendor and product follows, so pages can find their follow and link to it. */
  vendor?: string;
  product?: string;
  createdAt: string;
}

/** A follow request. Vendor and product follows give either the catalog id as target, or the slugs. */
export interface FollowRequest {
  type?: unknown;
  target?: unknown;
  vendor?: unknown;
  product?: unknown;
}

export type FollowCheck =
  | { ok: true; type: FollowType; target: string }
  | { ok: true; type: 'vendor' | 'product'; target?: string; vendor?: string; product?: string }
  | { ok: false; message: string };

const CATALOG_ID = /^[1-9][0-9]{0,9}$/;
const catalogSlug = (value: unknown) => (typeof value === 'string' && value.trim() && value.length <= 200 ? value.trim() : null);

const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/**
 * Checks and normalises a follow request. Actor slugs are checked against the database
 * separately; everything else must be one of the fixed options above.
 */
export function checkFollow(type: unknown, target: unknown, slugs: { vendor?: unknown; product?: unknown } = {}): FollowCheck {
  if (typeof type !== 'string' || !(FOLLOW_TYPES as readonly string[]).includes(type)) {
    return { ok: false, message: `type must be one of: ${FOLLOW_TYPES.join(', ')}.` };
  }
  if (type === 'vendor' || type === 'product') {
    if (typeof target === 'string' && CATALOG_ID.test(target.trim())) return { ok: true, type, target: target.trim() };
    if (typeof target === 'number' && CATALOG_ID.test(String(target))) return { ok: true, type, target: String(target) };
    const vendor = catalogSlug(slugs.vendor);
    const product = catalogSlug(slugs.product);
    if (type === 'vendor' && vendor) return { ok: true, type, vendor: vendor.toLowerCase() };
    if (type === 'product' && vendor && product) return { ok: true, type, vendor: vendor.toLowerCase(), product: product.toLowerCase() };
    return { ok: false, message: type === 'vendor' ? 'Give the vendor id as target, or its slug as vendor.' : 'Give the product id as target, or vendor and product slugs.' };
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
    default:
      return { ok: false, message: 'Unknown follow type.' };
  }
}

/** Label for a follow whose type has a fixed set of options. Actors are labelled from the database. */
export function fixedLabel(type: FollowType, target: string): string {
  if (type === 'kev') return KEV_FOLLOWS[target as KevFollow] ?? target;
  return target;
}
