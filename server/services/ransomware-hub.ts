/**
 * Data for the ransomware groups hub (WHA-20): the actors MITRE ATT&CK links to a ransomware family, and the
 * KEV entries CISA marks as used in ransomware campaigns. Plain SQL over a neon client passed in, so the page
 * function (api/page.ts) and the JSON API (api/index.ts) share one set of queries.
 */

import { actorSnippet, publishedProfile, showDrafts } from '../../client/src/lib/actor-profile.js';
import { RANSOMWARE_FAMILY_IDS, STATE_LINKED_SLUGS, type RansomwareGroupRow, type RansomwareHub } from '../../client/src/lib/ransomware.js';
import { loadActorFacts } from './actor-facts.js';
import type { Sql } from './hub-data.js';

const TOP_VENDORS = 8;

export async function getRansomwareHub(query: Sql): Promise<RansomwareHub> {
  const [groupRows, kevCounts, vendorRows] = await Promise.all([
    query`SELECT g.id, g.slug, g.name, g.aliases, g.last_updated,
                 (g.description ILIKE '%ransomware%') AS ransomware_in_description,
                 array_agg(DISTINCT s.name ORDER BY s.name) AS families
          FROM threat_groups g
          JOIN actor_software a ON a.threat_group_id = g.id
          JOIN attack_software s ON s.stix_id = a.software_stix_id
          WHERE s.attack_id = ANY(${RANSOMWARE_FAMILY_IDS}::text[]) AND g.attack_status = 'active'
          GROUP BY g.id`,
    query`SELECT count(*)::int AS total,
                 count(*) FILTER (WHERE known_ransomware_campaign_use = 'Known')::int AS known
          FROM known_exploited_vulnerabilities`,
    query`SELECT vendor_project, count(*)::int AS n FROM known_exploited_vulnerabilities
          WHERE known_ransomware_campaign_use = 'Known'
          GROUP BY vendor_project ORDER BY n DESC, vendor_project LIMIT ${TOP_VENDORS}`,
  ]);

  const actors = (groupRows as any[]).map((r) => ({ id: r.id as string, name: r.name as string, aliases: (r.aliases ?? []) as string[] }));
  // The line under each name is a nicety: if its queries fail, the groups are still listed.
  let facts = new Map<string, import('../../client/src/lib/actor-profile.js').ActorFacts>();
  try {
    facts = await loadActorFacts(query, actors);
  } catch {
    /* no snippets */
  }

  const drafts = showDrafts(process.env.VERCEL_ENV);
  const rows: RansomwareGroupRow[] = (groupRows as any[]).map((r) => {
    const f = facts.get(r.id);
    return {
      id: r.id,
      slug: r.slug ?? null,
      name: r.name,
      aliases: (r.aliases ?? []).filter(Boolean).slice(0, 4),
      families: (r.families ?? []) as string[],
      cveCount: f?.cves.length ?? 0,
      kevCount: f?.cves.filter((c) => c.inKev).length ?? 0,
      snippet: f ? actorSnippet(publishedProfile(r.slug, drafts), f) : '',
    };
  });

  // Groups whose own ATT&CK description talks about ransomware come first (it is what they are known for);
  // within that, the ones linked to the most ransomware families, then by name.
  const named = new Set((groupRows as any[]).filter((r) => r.ransomware_in_description).map((r) => r.id as string));
  const order = (a: RansomwareGroupRow, b: RansomwareGroupRow) =>
    Number(named.has(b.id)) - Number(named.has(a.id)) || b.families.length - a.families.length || b.kevCount - a.kevCount || a.name.localeCompare(b.name);
  const stateLinked = new Set(STATE_LINKED_SLUGS);
  const times = (groupRows as any[]).map((r) => Date.parse(r.last_updated)).filter((t) => Number.isFinite(t));
  const latest = times.length ? Math.max(...times) : null;

  return {
    groups: rows.filter((r) => !(r.slug && stateLinked.has(r.slug))).sort(order),
    stateLinked: rows.filter((r) => r.slug && stateLinked.has(r.slug)).sort(order),
    kev: {
      total: Number((kevCounts as any[])[0]?.total ?? 0),
      known: Number((kevCounts as any[])[0]?.known ?? 0),
      topVendors: (vendorRows as any[]).map((v) => ({ vendor: v.vendor_project, count: Number(v.n) })),
    },
    latest: latest === null ? null : new Date(latest).toISOString(),
  };
}
