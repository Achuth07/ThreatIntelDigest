/**
 * What MITRE ATT&CK and our CVE links say about a set of threat actors, read in three queries and shaped for
 * the profile text helpers (client/src/lib/actor-profile.ts). Shared by the threat actor directory and the
 * ransomware groups hub (WHA-20), so both describe an actor the same way.
 *
 * Plain SQL over a neon client passed in, like hub-data.ts.
 */

import type { ActorFacts } from '../../client/src/lib/actor-profile.js';
import type { Sql } from './hub-data.js';

export interface ActorFactsInput {
  id: string;
  name: string;
  aliases: string[] | null;
}

/** Facts for each actor, keyed by actor id. Throws if a query fails; callers decide how to fall back. */
export async function loadActorFacts(query: Sql, actors: ActorFactsInput[]): Promise<Map<string, ActorFacts>> {
  const ids = actors.map((actor) => actor.id);
  const [techRows, softwareRows, cveRows] = await Promise.all([
    query`SELECT at.threat_group_id AS gid, t.tactics, t.is_subtechnique
          FROM actor_techniques at JOIN attack_techniques t ON t.stix_id = at.technique_stix_id
          WHERE at.threat_group_id = ANY(${ids}::uuid[])`,
    query`SELECT asw.threat_group_id AS gid, s.name, s.software_type
          FROM actor_software asw JOIN attack_software s ON s.stix_id = asw.software_stix_id
          WHERE asw.threat_group_id = ANY(${ids}::uuid[]) ORDER BY s.name`,
    query`SELECT DISTINCT ON (c.threat_group_id, c.cve_id) c.threat_group_id AS gid, c.cve_id, c.confidence, (k.cve_id IS NOT NULL) AS in_kev
          FROM actor_cves c LEFT JOIN known_exploited_vulnerabilities k ON k.cve_id = c.cve_id
          WHERE c.threat_group_id = ANY(${ids}::uuid[])
          ORDER BY c.threat_group_id, c.cve_id, CASE c.confidence WHEN 'high' THEN 0 ELSE 1 END`,
  ]);

  const by = (rows: any[]) => {
    const map = new Map<string, any[]>();
    for (const row of rows) map.set(row.gid, [...(map.get(row.gid) ?? []), row]);
    return map;
  };
  const techByActor = by(techRows);
  const softwareByActor = by(softwareRows);
  const cveByActor = by(cveRows);

  const facts = new Map<string, ActorFacts>();
  for (const actor of actors) {
    facts.set(actor.id, {
      name: actor.name,
      attackId: null,
      aliases: actor.aliases ?? [],
      techniques: (techByActor.get(actor.id) ?? []).map((t) => ({ attackId: '', name: '', tactics: Array.isArray(t.tactics) ? t.tactics : [], isSubtechnique: !!t.is_subtechnique })),
      software: (softwareByActor.get(actor.id) ?? []).map((s) => ({ name: s.name, type: s.software_type })),
      cves: (cveByActor.get(actor.id) ?? []).map((c) => ({ cveId: c.cve_id, confidence: c.confidence, inKev: !!c.in_kev })),
    });
  }
  return facts;
}
