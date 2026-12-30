import { sql, type SQL } from 'drizzle-orm';

// The 'advisory' rows of actor_cves: CVEs that a joint government advisory on cisa.gov says a
// threat actor exploited (WHA-115). A person reads each advisory and adds it here. Matching names
// and CVE ids automatically is not safe: page footers list other advisories' CVEs, and some
// advisories list CVEs an actor only researched, scanned for, or got exploit code for.
//
// To add an advisory:
// - Add only CVEs its text says the actor exploited, for an actor it names. If it names no actor
//   that has a profile, leave it out rather than guess.
// - `quote` is the advisory's own words, with … where words are left out. {cve} stands for the
//   CVE id, for advisories that give the CVEs as a list.
// - Set `hedged` when the advisory itself has doubts about the actor or the exploitation. The link
//   then gets low confidence.

export interface AdvisoryLink {
  advisory: string;
  /** ATT&CK group ID, with the name for whoever reads this list. */
  attackId: string;
  actor: string;
  cves: string[];
  quote: string;
  hedged?: true;
}

const FOX_KITTEN = { attackId: 'G0117', actor: 'Fox Kitten' };
const DRAGONFLY = { attackId: 'G0035', actor: 'Dragonfly' };
const VOLT_TYPHOON = { attackId: 'G1017', actor: 'Volt Typhoon' };
const APT29 = { attackId: 'G0016', actor: 'APT29' };
const APT28 = { attackId: 'G0007', actor: 'APT28' };

export const ADVISORY_LINKS: AdvisoryLink[] = [
  {
    advisory: 'aa20-259a', ...FOX_KITTEN, hedged: true, // "indicates a correlation with" Pioneer Kitten
    cves: ['CVE-2019-11510', 'CVE-2019-11539', 'CVE-2019-19781', 'CVE-2020-5902'],
    quote: 'CISA and the FBI have observed the threat actor exploiting multiple CVEs, including CVE-2019-11510, CVE-2019-11539, CVE-2019-19781, and CVE-2020-5902.',
  },
  {
    // CVE-2019-10149 is left out: the advisory says only "possibly enabled by".
    advisory: 'aa20-296a', ...DRAGONFLY, cves: ['CVE-2019-19781', 'CVE-2020-0688'],
    quote: 'This actor continues to exploit a Citrix Directory Traversal Bug (CVE-2019-19781) and a Microsoft Exchange remote code execution flaw (CVE-2020-0688).',
  },
  {
    advisory: 'aa20-296a', ...DRAGONFLY, cves: ['CVE-2018-13379', 'CVE-2020-1472'],
    quote: 'the APT actor enumerated and exploited a Fortinet VPN vulnerability (CVE-2018-13379) for Initial Access … and a Windows Netlogon vulnerability (CVE-2020-1472) to obtain access to Windows Active Directory (AD) servers',
  },
  {
    advisory: 'aa21-116a', ...APT29, cves: ['CVE-2019-19781'],
    quote: 'SVR actors used CVE-2019-19781, a zero-day exploit at the time, against a virtual private network (VPN) appliance to obtain network access.',
  },
  {
    advisory: 'aa23-144a', ...VOLT_TYPHOON, cves: ['CVE-2021-40539', 'CVE-2021-27860'],
    quote: 'Exploiting vulnerabilities … in widely used software including, but not limited to: … {cve}',
  },
  {
    advisory: 'aa23-158a', attackId: 'G0092', actor: 'TA505', cves: ['CVE-2023-34362'],
    quote: 'CL0P Ransomware Gang, also known as TA505, began exploiting a previously unknown SQL injection vulnerability (CVE-2023-34362) in Progress Software\'s managed file transfer (MFT) solution known as MOVEit Transfer.',
  },
  {
    advisory: 'aa23-158a', attackId: 'G0092', actor: 'TA505', cves: ['CVE-2023-0669'],
    quote: 'the CL0P ransomware group launched a campaign using a zero-day vulnerability, now catalogued as CVE-2023-0669, to target the GoAnywhere MFT platform.',
  },
  {
    advisory: 'aa23-347a', ...APT29, cves: ['CVE-2023-42793'],
    quote: 'The SVR started to exploit Internet-connected JetBrains TeamCity servers … in late September 2023 using CVE-2023-42793',
  },
  {
    advisory: 'aa23-352a', attackId: 'G1040', actor: 'Play', cves: ['CVE-2018-13379', 'CVE-2020-12812', 'CVE-2022-41040', 'CVE-2022-41082'],
    quote: 'exploitation of public-facing applications … specifically through known FortiOS (CVE-2018-13379 and CVE-2020-12812) and Microsoft Exchange (ProxyNotShell [CVE-2022-41040 and CVE-2022-41082]) vulnerabilities.',
  },
  {
    advisory: 'aa24-038a', ...VOLT_TYPHOON, cves: ['CVE-2022-42475'], hedged: true,
    quote: 'In one confirmed compromise, Volt Typhoon actors likely obtained initial access by exploiting CVE-2022-42475 in a network perimeter FortiGate 300D firewall that was not patched.',
  },
  {
    advisory: 'aa24-109a', attackId: 'G1024', actor: 'Akira', cves: ['CVE-2020-3259', 'CVE-2023-20269'],
    quote: 'Akira threat actors obtaining initial access to organizations through a virtual private network (VPN) service without multifactor authentication (MFA) configured … mostly using known Cisco vulnerabilities … CVE-2020-3259 and CVE-2023-20269.',
  },
  {
    advisory: 'aa24-190a', attackId: 'G0065', actor: 'Leviathan', cves: ['CVE-2021-44228', 'CVE-2021-31207', 'CVE-2021-26084', 'CVE-2021-34523', 'CVE-2021-34473'],
    quote: 'APT40 rapidly exploits newly public vulnerabilities in widely used software such as Log4J (CVE-2021-44228), Atlassian Confluence (CVE-2021-31207, CVE-2021-26084) and Microsoft Exchange (CVE-2021-31207, CVE-2021-34523, CVE-2021-34473).',
  },
  {
    // CVE-2024-24919 is left out: the actors were seen scanning and probing for it.
    advisory: 'aa24-241a', ...FOX_KITTEN, cves: ['CVE-2019-19781', 'CVE-2023-3519', 'CVE-2022-1388', 'CVE-2024-21887', 'CVE-2024-3400'],
    quote: 'initial access is usually obtained via exploiting a public-facing networking device, such as Citrix Netscaler (CVE-2019-19781 and CVE-2023-3519), F5 BIG-IP (CVE-2022-1388), Pulse Secure/Ivanti VPNs (CVE-2024-21887), and, more recently, PanOS firewalls (CVE-2024-3400)',
  },
  {
    // Its other list (CVE-2020-1472 and four more) is exploit code obtained "but not exploiting".
    advisory: 'aa24-249a', attackId: 'G1003', actor: 'Ember Bear', cves: ['CVE-2021-33044', 'CVE-2021-33045', 'CVE-2022-26134', 'CVE-2022-26138', 'CVE-2022-3236'],
    quote: 'Unit 29155 cyber actors have exploited the following CVEs for initial access … {cve}',
  },
  {
    advisory: 'aa25-071a', attackId: 'G1051', actor: 'Medusa Group', cves: ['CVE-2024-1709', 'CVE-2023-48788'],
    quote: 'Exploitation of unpatched software vulnerabilities … such as the ScreenConnect vulnerability CVE-2024-1709 … and Fortinet EMS SQL injection vulnerability [CVE-2023-48788',
  },
  {
    advisory: 'aa25-141a', ...APT28, cves: ['CVE-2023-23397'],
    quote: 'to gain initial access to targeted entities, including (but not limited to): … Outlook NTLM vulnerability (CVE-2023-23397)',
  },
  {
    advisory: 'aa25-141a', ...APT28, cves: ['CVE-2020-12641', 'CVE-2020-35730', 'CVE-2021-44026'],
    quote: 'to gain initial access to targeted entities, including (but not limited to): … Roundcube vulnerabilities (CVE-2020-12641, CVE-2020-35730, CVE-2021-44026)',
  },
  {
    advisory: 'aa25-141a', ...APT28, cves: ['CVE-2023-38831'],
    quote: 'to gain initial access to targeted entities, including (but not limited to): … Exploitation of WinRAR vulnerability (CVE-2023-38831)',
  },
  {
    advisory: 'aa25-239a', attackId: 'G1045', actor: 'Salt Typhoon', hedged: true,
    cves: ['CVE-2024-21887', 'CVE-2023-46805', 'CVE-2024-3400', 'CVE-2023-20273', 'CVE-2023-20198', 'CVE-2018-0171'],
    quote: 'This activity partially overlaps with cyber threat actor reporting by the cybersecurity industry—commonly referred to as Salt Typhoon … Exploited CVEs include: … {cve}',
  },
  {
    advisory: 'aa26-194a', ...DRAGONFLY, cves: ['CVE-2018-0171', 'CVE-2008-4128'],
    quote: 'The actors previously exploited at least the following CVEs … {cve}',
  },
];

export const advisoryUrl = (advisory: string) => `https://www.cisa.gov/news-events/cybersecurity-advisories/${advisory}`;

export interface AdvisoryRow { attackId: string; cveId: string; confidence: 'high' | 'low'; evidence: string; evidenceUrl: string; evidenceCount: number }

/** One row per actor and CVE. Of several advisories, a plain statement beats a hedged one, then the newest wins. */
export function advisoryRows(links: AdvisoryLink[] = ADVISORY_LINKS): AdvisoryRow[] {
  const byPair = new Map<string, { link: AdvisoryLink; cveId: string }[]>();
  for (const link of links) {
    for (const cveId of link.cves) {
      const key = `${link.attackId}|${cveId}`;
      byPair.set(key, [...(byPair.get(key) ?? []), { link, cveId }]);
    }
  }
  return [...byPair.values()].map(found => {
    const [{ link, cveId }] = [...found].sort((a, b) =>
      Number(a.link.hedged ?? false) - Number(b.link.hedged ?? false) || b.link.advisory.localeCompare(a.link.advisory));
    return {
      attackId: link.attackId, cveId, confidence: link.hedged ? 'low' : 'high', evidence: link.quote.replace('{cve}', cveId),
      evidenceUrl: advisoryUrl(link.advisory), evidenceCount: new Set(found.map(f => f.link.advisory)).size,
    };
  });
}

interface Executor { execute(query: SQL): Promise<{ rows: any[] }> }
interface Database extends Executor { transaction<T>(run: (tx: Executor) => Promise<T>): Promise<T> }

/** Makes the 'advisory' rows of actor_cves match the list above, writing only what differs. */
export async function syncAdvisoryActorCves(db: Database, links: AdvisoryLink[] = ADVISORY_LINKS) {
  const rows = advisoryRows(links);
  return db.transaction(async tx => {
    const attackIds = [...new Set(rows.map(row => row.attackId))];
    const { rows: groups } = attackIds.length
      ? await tx.execute(sql`SELECT id, attack_id FROM threat_groups WHERE attack_status = 'active' AND attack_id IN ${attackIds}`)
      : { rows: [] };
    const groupIds = new Map<string, string>(groups.map(group => [group.attack_id, group.id]));
    const { rows: existing } = await tx.execute(sql`SELECT threat_group_id, cve_id, confidence, evidence, evidence_url, evidence_count FROM actor_cves WHERE source = 'advisory'`);
    const current = new Map<string, any>(existing.map(row => [`${row.threat_group_id}|${row.cve_id}`, row]));

    const wanted = rows.flatMap(row => (groupIds.has(row.attackId) ? [{ ...row, groupId: groupIds.get(row.attackId)! }] : []));
    const changed = wanted.filter(row => {
      const old = current.get(`${row.groupId}|${row.cveId}`);
      return !old || old.confidence !== row.confidence || old.evidence !== row.evidence || old.evidence_url !== row.evidenceUrl || old.evidence_count !== row.evidenceCount;
    });
    const keep = new Set(wanted.map(row => `${row.groupId}|${row.cveId}`));
    const gone = existing.filter(row => !keep.has(`${row.threat_group_id}|${row.cve_id}`));

    if (changed.length) {
      await tx.execute(sql`
        INSERT INTO actor_cves (threat_group_id, cve_id, source, confidence, evidence, evidence_url, evidence_count)
        VALUES ${sql.join(changed.map(row => sql`(${row.groupId}::uuid, ${row.cveId}, 'advisory', ${row.confidence}, ${row.evidence}, ${row.evidenceUrl}, ${row.evidenceCount})`), sql`, `)}
        ON CONFLICT (threat_group_id, cve_id, source) DO UPDATE SET confidence = EXCLUDED.confidence, evidence = EXCLUDED.evidence,
          evidence_url = EXCLUDED.evidence_url, evidence_count = EXCLUDED.evidence_count, updated_at = now()`);
    }
    if (gone.length) {
      await tx.execute(sql`DELETE FROM actor_cves WHERE source = 'advisory' AND (threat_group_id, cve_id) IN (${sql.join(gone.map(row => sql`(${row.threat_group_id}::uuid, ${row.cve_id})`), sql`, `)})`);
    }
    return { links: wanted.length, written: changed.length, removed: gone.length, unknownActors: attackIds.filter(id => !groupIds.has(id)) };
  });
}
