import { XMLParser } from 'fast-xml-parser';
import { sql, type SQL } from 'drizzle-orm';

// The CWE catalog behind GET /v1/weaknesses (WHA-60). Parses MITRE's full CWE list
// (https://cwe.mitre.org/data/xml/cwec_latest.xml.zip) into catalog rows and upserts them into
// cwe_categories. The list holds every weakness and grouping MITRE publishes (groupings were
// called categories before CWE 5), deprecated and obsolete ones included: NVD still assigns some
// of those to old CVEs (CWE-264, CWE-310, CWE-399), so they have to resolve. Views are not
// weaknesses and are left out.

export interface CweEntry {
  id: string;
  name: string;
  description: string;
  kind: 'weakness' | 'grouping' | 'nvd';
  abstraction: string | null;
  status: string | null;
  parents: string[];
  // Only used when the row is new: what the older ingest_attack_types.py stores in `category`.
  group: string;
}

// NVD marks CVEs it cannot map to a specific CWE with these two values; they are not in MITRE's list.
export const NVD_ENTRIES: CweEntry[] = [
  {
    id: 'NVD-CWE-noinfo', name: 'Insufficient Information', kind: 'nvd', abstraction: null, status: null, parents: [], group: 'NVD placeholder',
    description: 'NVD has too little information about the cause of the vulnerability to name a weakness for it. This is not a CWE entry.',
  },
  {
    id: 'NVD-CWE-Other', name: 'Other', kind: 'nvd', abstraction: null, status: null, parents: [], group: 'NVD placeholder',
    description: 'NVD maps CVEs to a subset of the CWE list, and the weakness behind this vulnerability is not in that subset. This is not a CWE entry.',
  },
];

const ARRAYS = new Set(['Weakness', 'Category', 'Grouping', 'Related_Weakness']);

// Text of an element that may carry attributes or markup: the string itself or its #text parts.
function textOf(node: unknown): string {
  if (node == null) return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(textOf).join(' ');
  if (typeof node === 'object') return Object.entries(node as Record<string, unknown>).filter(([key]) => !key.startsWith('@_')).map(([, value]) => textOf(value)).join(' ');
  return '';
}
const clean = (value: string) => value.replace(/\s+/g, ' ').trim();

export function parseCweXml(xml: string): CweEntry[] {
  const parser = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: '@_', removeNSPrefix: true, isArray: name => ARRAYS.has(name), processEntities: true });
  const root = parser.parse(xml).Weakness_Catalog;
  if (!root) throw new Error('Not a CWE catalog: no Weakness_Catalog element.');

  const entries: CweEntry[] = [];
  for (const node of root.Weaknesses?.Weakness ?? []) {
    // ChildOf in the research view (1000) is the family tree people mean; fall back to any ChildOf.
    const childOf = (node.Related_Weaknesses?.Related_Weakness ?? []).filter((rel: any) => rel['@_Nature'] === 'ChildOf');
    const primary = childOf.filter((rel: any) => String(rel['@_View_ID']) === '1000');
    const parents = [...new Set<string>((primary.length ? primary : childOf).map((rel: any) => `CWE-${rel['@_CWE_ID']}`))];
    entries.push({
      id: `CWE-${node['@_ID']}`, name: clean(String(node['@_Name'])), description: clean(textOf(node.Description)),
      kind: 'weakness', abstraction: node['@_Abstraction'] ?? null, status: node['@_Status'] ?? null, parents, group: '',
    });
  }
  // MITRE's current list calls these Groupings; older releases had Categories.
  for (const node of [...(root.Groupings?.Grouping ?? []), ...(root.Categories?.Category ?? [])]) {
    entries.push({
      id: `CWE-${node['@_ID']}`, name: clean(String(node['@_Name'])), description: clean(textOf(node.Summary ?? node.Description)),
      kind: 'grouping', abstraction: null, status: node['@_Status'] ?? null, parents: [], group: 'Grouping',
    });
  }

  // Weaknesses are grouped under their root ancestor, like the older ingest did. A cycle or an
  // unknown parent ends the walk at the last entry reached.
  const byId = new Map(entries.map(entry => [entry.id, entry]));
  for (const entry of entries) {
    if (entry.kind !== 'weakness') continue;
    let current = entry;
    const seen = new Set([entry.id]);
    while (current.parents.length) {
      const next = byId.get(current.parents[0]);
      if (!next || seen.has(next.id)) break;
      seen.add(next.id);
      current = next;
    }
    entry.group = current.name;
  }
  if (entries.length === 0) throw new Error('The CWE catalog has no entries.');
  return [...entries, ...NVD_ENTRIES];
}

interface Executor { execute(query: SQL): Promise<{ rows: any[]; rowCount?: number | null }> }

// Upserts in batches. `category` is only written for new rows, so the groups the older ingest
// chose for the 944 entries it covered stay as they are. Returns how many rows were written.
export async function upsertCatalog(db: Executor, entries: CweEntry[], batchSize = 200): Promise<number> {
  let written = 0;
  for (let i = 0; i < entries.length; i += batchSize) {
    const rows = entries.slice(i, i + batchSize).map(e =>
      sql`(${e.id}, ${e.name}, ${e.group || 'Other'}, ${e.description}, ${e.kind}, ${e.abstraction}, ${e.status}, ${`{${e.parents.join(',')}}`}::text[])`);
    const result = await db.execute(sql`
      INSERT INTO cwe_categories (id, name, category, description, kind, abstraction, status, parents)
      VALUES ${sql.join(rows, sql`, `)}
      ON CONFLICT (id) DO UPDATE SET
        name = EXCLUDED.name, description = EXCLUDED.description, kind = EXCLUDED.kind,
        abstraction = EXCLUDED.abstraction, status = EXCLUDED.status, parents = EXCLUDED.parents, last_updated = now()
      WHERE (cwe_categories.name, cwe_categories.description, cwe_categories.kind, cwe_categories.abstraction, cwe_categories.status, cwe_categories.parents)
        IS DISTINCT FROM (EXCLUDED.name, EXCLUDED.description, EXCLUDED.kind, EXCLUDED.abstraction, EXCLUDED.status, EXCLUDED.parents)
    `);
    written += result.rowCount ?? 0;
  }
  return written;
}
