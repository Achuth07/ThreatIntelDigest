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
