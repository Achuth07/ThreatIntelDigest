import { z } from '@hono/zod-openapi';
import { SITE } from './cve.js';

// Vendor and product serialisers for v1 (WHA-61). Names are CPE vendor and product names, the same
// values the vendor and product filters on /v1/cves take.

const API = 'https://api.whatcyber.com/v1';
const part = (value: string) => encodeURIComponent(value);

export const VendorSchema = z.object({
  name: z.string().openapi({ description: 'CPE vendor name. Use it in paths and as the vendor filter on /cves.', example: 'microsoft' }),
  display_name: z.string().openapi({ example: 'Microsoft' }),
  cve_count: z.number().int(),
  kev_count: z.number().int().openapi({ description: 'How many of its CVEs are in CISA KEV.' }),
  product_count: z.number().int(),
  links: z.object({ cves: z.string(), products: z.string(), whatcyber: z.string().nullable() }),
}).openapi('Vendor');

export const ProductSchema = z.object({
  name: z.string().openapi({ description: 'CPE product name.', example: 'exchange_server' }),
  display_name: z.string(),
  vendor: z.string(),
  vendor_display_name: z.string(),
  cve_count: z.number().int(),
  kev_count: z.number().int(),
  links: z.object({ cves: z.string(), vendor: z.string() }),
}).openapi('Product');

export function serializeVendor(row: any): z.infer<typeof VendorSchema> {
  return {
    name: row.slug,
    display_name: row.display_name,
    cve_count: Number(row.cve_count ?? 0),
    kev_count: Number(row.kev_count ?? 0),
    product_count: Number(row.product_count ?? 0),
    links: {
      cves: `${API}/vendors/${part(row.slug)}/cves`,
      products: `${API}/vendors/${part(row.slug)}/products`,
      // Only the busiest vendors have a page on the site (vendor_stats).
      whatcyber: row.hub_slug ? `${SITE}/vendors/${row.hub_slug}` : null,
    },
  };
}

export function serializeProduct(row: any): z.infer<typeof ProductSchema> {
  return {
    name: row.slug,
    display_name: row.display_name,
    vendor: row.vendor_slug,
    vendor_display_name: row.vendor_display_name,
    cve_count: Number(row.cve_count ?? 0),
    kev_count: Number(row.kev_count ?? 0),
    links: {
      cves: `${API}/vendors/${part(row.vendor_slug)}/products/${part(row.slug)}/cves`,
      vendor: `${API}/vendors/${part(row.vendor_slug)}`,
    },
  };
}

// Weaknesses (WHA-60). ids are CWE ids (CWE-79); NVD's two placeholders keep their NVD names.
export const WeaknessSchema = z.object({
  id: z.string().openapi({ description: 'CWE id. Use it in paths and as the cwe filter on /cves.', example: 'CWE-79' }),
  name: z.string().openapi({ example: "Improper Neutralization of Input During Web Page Generation ('Cross-site Scripting')" }),
  description: z.string(),
  kind: z.enum(['weakness', 'grouping', 'nvd']).openapi({ description: 'weakness or grouping (formerly category) are MITRE entries. nvd marks NVD-CWE-noinfo and NVD-CWE-Other, which NVD assigns when no CWE fits.' }),
  abstraction: z.string().nullable().openapi({ description: 'Pillar, Class, Base, Variant or Compound for weaknesses; null otherwise.', example: 'Base' }),
  status: z.string().nullable().openapi({ description: "MITRE's status, e.g. Stable, Draft, Incomplete, Deprecated or Obsolete. Deprecated and obsolete entries still appear on old CVEs.", example: 'Stable' }),
  parents: z.array(z.string()).openapi({ description: 'Parent CWE ids in MITRE\'s research view.' }),
  cve_count: z.number().int().openapi({ description: 'CVEs that list this weakness.' }),
  kev_count: z.number().int().openapi({ description: 'How many of those are in CISA KEV.' }),
  links: z.object({ cves: z.string(), mitre: z.string().nullable(), whatcyber: z.string().nullable() }),
}).openapi('Weakness');

export function serializeWeakness(row: any): z.infer<typeof WeaknessSchema> {
  const number = /^CWE-(\d+)$/.exec(row.id)?.[1];
  return {
    id: row.id,
    name: row.name,
    description: row.description ?? '',
    kind: row.kind,
    abstraction: row.abstraction ?? null,
    status: row.status ?? null,
    parents: row.parents ?? [],
    cve_count: Number(row.cve_count ?? 0),
    kev_count: Number(row.kev_count ?? 0),
    links: {
      cves: `${API}/weaknesses/${part(row.id)}/cves`,
      mitre: number ? `https://cwe.mitre.org/data/definitions/${number}.html` : null,
      // Only the most common weaknesses have a page on the site (cwe_stats).
      whatcyber: row.hub_id ? `${SITE}/cwe/${row.hub_id}` : null,
    },
  };
}
