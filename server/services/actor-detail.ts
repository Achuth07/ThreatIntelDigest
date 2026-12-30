/**
 * Threat actors as the directory and the profile pages show them. Plain SQL over a neon client passed in,
 * like hub-data.ts, so the JSON API, the server-rendered pages and the published copies in R2
 * (page-snapshots.ts) all come from the same queries.
 */

import { actorSnippet, publishedProfile } from '../../client/src/lib/actor-profile.js';
import { UUID_PATTERN } from '../../client/src/lib/urls.js';
import { loadActorFacts } from './actor-facts.js';
import { cleanAttackText } from './attack-import.js';
import type { Sql } from './hub-data.js';
import type { ActorBodyData, ActorsHubData } from './page-body.js';

export interface ActorRow {
  id: string;
  stixId: string;
  name: string;
  slug: string | null;
  description: string | null;
  aliases: string[] | null;
  lastUpdated: string | null;
  createdAt: string | null;
  attackId: string | null;
  attackStatus: string;
  revokedBy: string | null;
}

/** What GET /api/threat-groups/:id answers, apart from `profile`, which depends on the environment. */
export interface ActorDetail extends ActorRow {
  attackUrl: string | null;
  recentArticles: { id: string; title: string; summary: string | null; publishedAt: string; url: string; source: string; threatLevel: string | null }[];
  techniques: { attackId: string; name: string; tactics: string[]; isSubtechnique: boolean; procedure: string }[];
  software: { attackId: string; name: string; type: string; aliases: string[]; procedure: string }[];
  cves: {
    cveId: string; source: string; confidence: string; evidence: string; evidenceUrl: string | null; evidenceCount: number | null;
    inKev: boolean; cvssV3Score: number | null; cvssV3Severity: string | null;
  }[];
}

/** `snippet` is the short line in the directory. */
export type ActorListRow = ActorRow & { snippet: string | null };

// These timestamps have no zone and hold UTC; to_char keeps the reader's own time zone out of it.
const toActor = (r: any): ActorRow => ({
  id: r.id, stixId: r.stix_id, name: r.name, slug: r.slug ?? null, description: r.description ?? null, aliases: r.aliases ?? null,
  lastUpdated: r.last_updated ?? null, createdAt: r.created_at ?? null, attackId: r.attack_id ?? null,
  attackStatus: r.attack_status, revokedBy: r.revoked_by ?? null,
});

/** Every actor, most recently updated first. */
export async function loadActorList(query: Sql, drafts: boolean): Promise<ActorListRow[]> {
  const rows = await query`
    SELECT id, stix_id, name, slug, description, aliases, attack_id, attack_status, revoked_by,
           to_char(g.last_updated, 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS last_updated,
           to_char(g.created_at, 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS created_at
    FROM threat_groups g ORDER BY g.last_updated DESC NULLS LAST, name`;
  const actors = rows.map(toActor);
  const facts = await loadActorFacts(query, actors);
  return actors.map((a) => ({ ...a, snippet: actorSnippet(publishedProfile(a.slug, drafts), facts.get(a.id)!) || null }));
}

export function actorsPage(actors: ActorListRow[], page: number, pageSize: number): ActorsHubData {
  return {
    page,
    total: actors.length,
    totalPages: Math.max(1, Math.ceil(actors.length / pageSize)),
    latest: actors[0]?.lastUpdated ?? null,
    entries: actors.slice((page - 1) * pageSize, page * pageSize),
  };
}

/** One actor by its slug or by its id (the old address). null = no such actor. */
export async function loadActorDetail(query: Sql, idOrSlug: string): Promise<ActorDetail | null> {
  const isId = UUID_PATTERN.test(idOrSlug);
  const [row] = await query`
    SELECT id, stix_id, name, slug, description, aliases, attack_id, attack_status, revoked_by,
           to_char(g.last_updated, 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS last_updated,
           to_char(g.created_at, 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS created_at
    FROM threat_groups g WHERE CASE WHEN ${isId}::boolean THEN g.id::text ELSE g.slug END = ${idOrSlug.toLowerCase()}`;
  if (!row) return null;
  const actor = toActor(row);

  const [articles, techniques, software, cves] = await Promise.all([
    query`SELECT a.id, a.title, a.summary, a.url, a.source, a.threat_level,
                 to_char(a.published_at, 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS published
          FROM article_threat_groups atg JOIN articles a ON a.id = atg.article_id
          WHERE atg.threat_group_id = ${actor.id} ORDER BY a.published_at DESC LIMIT 20`,
    query`SELECT t.attack_id, t.name, t.tactics, t.is_subtechnique, at.description
          FROM actor_techniques at JOIN attack_techniques t ON t.stix_id = at.technique_stix_id
          WHERE at.threat_group_id = ${actor.id} ORDER BY t.attack_id`,
    query`SELECT s.attack_id, s.name, s.software_type, s.aliases, asw.description
          FROM actor_software asw JOIN attack_software s ON s.stix_id = asw.software_stix_id
          WHERE asw.threat_group_id = ${actor.id} ORDER BY s.name`,
    // One row per CVE, keeping the strongest source. KEV and CVSS help readers judge the link.
    query`SELECT DISTINCT ON (c.cve_id) c.cve_id, c.source, c.confidence, c.evidence, c.evidence_url, c.evidence_count,
                 (k.cve_id IS NOT NULL) AS in_kev, v.cvss_v3_score, v.cvss_v3_severity
          FROM actor_cves c
          LEFT JOIN known_exploited_vulnerabilities k ON k.cve_id = c.cve_id
          LEFT JOIN vulnerabilities v ON v.id = c.cve_id
          WHERE c.threat_group_id = ${actor.id}
          ORDER BY c.cve_id, CASE c.confidence WHEN 'high' THEN 0 ELSE 1 END, c.source`,
  ]);

  return {
    ...actor,
    attackUrl: actor.attackId ? `https://attack.mitre.org/groups/${actor.attackId}/` : null,
    recentArticles: articles.map((r) => ({ id: r.id, title: r.title, summary: r.summary, publishedAt: r.published, url: r.url, source: r.source, threatLevel: r.threat_level })),
    techniques: techniques.map((r) => ({ attackId: r.attack_id, name: r.name, tactics: r.tactics ?? [], isSubtechnique: r.is_subtechnique, procedure: cleanAttackText(r.description) })),
    software: software.map((r) => ({ attackId: r.attack_id, name: r.name, type: r.software_type, aliases: r.aliases ?? [], procedure: cleanAttackText(r.description) })),
    cves: cves
      .map((r) => ({
        cveId: r.cve_id, source: r.source, confidence: r.confidence, evidence: cleanAttackText(r.evidence), evidenceUrl: r.evidence_url,
        evidenceCount: r.evidence_count, inKev: r.in_kev, cvssV3Score: r.cvss_v3_score !== null ? Number(r.cvss_v3_score) : null, cvssV3Severity: r.cvss_v3_severity,
      }))
      .sort((a, b) => (a.confidence === b.confidence ? b.cveId.localeCompare(a.cveId) : a.confidence === 'high' ? -1 : 1)),
  };
}

/** The same actor in the shape the server-rendered page uses. */
export function actorBody(actor: ActorDetail): ActorBodyData {
  return {
    id: actor.id, slug: actor.slug, name: actor.name, aliases: actor.aliases, description: actor.description, attackId: actor.attackId,
    techniques: actor.techniques,
    software: actor.software,
    cves: actor.cves.map((c) => ({ cveId: c.cveId, source: c.source, confidence: c.confidence, inKev: c.inKev, cvssScore: c.cvssV3Score })),
    articles: actor.recentArticles.slice(0, 5),
  };
}
