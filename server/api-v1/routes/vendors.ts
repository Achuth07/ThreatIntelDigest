import { createRoute, z, type OpenAPIHono } from '@hono/zod-openapi';
import { sql, type SQL } from 'drizzle-orm';
import { getDb } from '../../db.js';
import { requireScope } from '../lib/scopes.js';
import {
  ErrorSchema, PageQuery, authErrors, errorBody, jsonContent, listEnvelope, listSchema, offsetOf, pageTooDeep,
  validationDetails, MAX_OFFSET,
} from '../lib/responses.js';
import { CveListItemSchema } from '../serializers/cve.js';
import { ProductSchema, VendorSchema, serializeProduct, serializeVendor } from '../serializers/catalog.js';
import { ListQuery as CveListQuery, listCves } from './cves.js';
import type { ApiEnv } from '../app.js';

// Vendors and products from the CPE catalog (WHA-61), on OpenCVE's paths:
//   /vendors, /vendors/{name}, /vendors/{name}/cves,
//   /vendors/{name}/products, /vendors/{name}/products/{product}, /vendors/{name}/products/{product}/cves
// Scope: catalog:read. Counts come from the vendor_cve_counts and product_cve_counts rollups
// (migration 017), refreshed after each hourly sync, never from a live COUNT. The /cves routes run
// the GET /v1/cves query with the vendor or product taken from the path.

const SCOPE = 'catalog:read';
const SORTS = ['name', '-name', '-cve_count', '-kev_count'] as const;

const CatalogQuery = PageQuery.extend({
  search: z.string().trim().min(1).max(100).optional().openapi({ description: 'Prefix of the name or display name, case-insensitive.' }),
  sort: z.enum(SORTS).default('name').openapi({ description: 'name (A to Z), -name, -cve_count or -kev_count.' }),
});
const CATALOG_PARAMS = Object.keys(CatalogQuery.shape);

// The /v1/cves filters, minus the ones the path fixes.
const VendorCvesQuery = CveListQuery.omit({ vendor: true });
const VENDOR_CVES_PARAMS = Object.keys(VendorCvesQuery.shape);
const ProductCvesQuery = CveListQuery.omit({ vendor: true, product: true });
const PRODUCT_CVES_PARAMS = Object.keys(ProductCvesQuery.shape);

const vendorParam = z.object({ name: z.string().openapi({ example: 'microsoft' }) });
const productParams = z.object({ name: z.string().openapi({ example: 'microsoft' }), product: z.string().openapi({ example: 'exchange_server' }) });
const notFound = jsonContent(ErrorSchema, 'Unknown vendor or product');
const badRequest400 = jsonContent(ErrorSchema, 'Invalid parameters');
const cveList = jsonContent(listSchema(CveListItemSchema, 'CatalogCveList'), 'A page of CVEs, as GET /cves returns them');

const routes = {
  vendors: createRoute({
    method: 'get', path: '/vendors', tags: ['Vendors and products'], summary: 'List vendors',
    middleware: [requireScope(SCOPE)] as const, request: { query: CatalogQuery },
    responses: { 200: jsonContent(listSchema(VendorSchema, 'VendorList'), 'A page of vendors'), 400: badRequest400, ...authErrors(SCOPE) },
  }),
  vendor: createRoute({
    method: 'get', path: '/vendors/{name}', tags: ['Vendors and products'], summary: 'Get one vendor',
    middleware: [requireScope(SCOPE)] as const, request: { params: vendorParam },
    responses: { 200: jsonContent(VendorSchema, 'The vendor'), 404: notFound, ...authErrors(SCOPE) },
  }),
  vendorCves: createRoute({
    method: 'get', path: '/vendors/{name}/cves', tags: ['Vendors and products'], summary: "List a vendor's CVEs",
    middleware: [requireScope(SCOPE)] as const, request: { params: vendorParam, query: VendorCvesQuery },
    responses: { 200: cveList, 400: badRequest400, 404: notFound, ...authErrors(SCOPE) },
  }),
  products: createRoute({
    method: 'get', path: '/vendors/{name}/products', tags: ['Vendors and products'], summary: "List a vendor's products",
    middleware: [requireScope(SCOPE)] as const, request: { params: vendorParam, query: CatalogQuery },
    responses: { 200: jsonContent(listSchema(ProductSchema, 'ProductList'), 'A page of products'), 400: badRequest400, 404: notFound, ...authErrors(SCOPE) },
  }),
  product: createRoute({
    method: 'get', path: '/vendors/{name}/products/{product}', tags: ['Vendors and products'], summary: 'Get one product',
    middleware: [requireScope(SCOPE)] as const, request: { params: productParams },
    responses: { 200: jsonContent(ProductSchema, 'The product'), 404: notFound, ...authErrors(SCOPE) },
  }),
  productCves: createRoute({
    method: 'get', path: '/vendors/{name}/products/{product}/cves', tags: ['Vendors and products'], summary: "List a product's CVEs",
    middleware: [requireScope(SCOPE)] as const, request: { params: productParams, query: ProductCvesQuery },
    responses: { 200: cveList, 400: badRequest400, 404: notFound, ...authErrors(SCOPE) },
  }),
};

const VENDOR_COLUMNS = sql`ve.id, ve.slug, ve.display_name, c.cve_count, c.kev_count, c.product_count, vs.slug AS hub_slug`;
const VENDOR_FROM = sql`vendors ve LEFT JOIN vendor_cve_counts c ON c.vendor_id = ve.id
  LEFT JOIN LATERAL (SELECT slug FROM vendor_stats WHERE vendor = ve.slug ORDER BY rank LIMIT 1) vs ON true`;
const PRODUCT_COLUMNS = sql`p.id, p.slug, p.display_name, ve.slug AS vendor_slug, ve.display_name AS vendor_display_name, c.cve_count, c.kev_count`;
const PRODUCT_FROM = sql`products p JOIN vendors ve ON ve.id = p.vendor_id LEFT JOIN product_cve_counts c ON c.product_id = p.id`;

// Escapes % and _ so the search text is matched literally as a prefix.
const prefix = (value: string) => `${value.toLowerCase().replace(/[\\%_]/g, ch => `\\${ch}`)}%`;

function searchFilter(alias: SQL, search: string | undefined): SQL | null {
  if (!search) return null;
  const pattern = prefix(search);
  return sql`(${alias}.slug LIKE ${pattern} OR lower(${alias}.display_name) LIKE ${pattern})`;
}

function orderBy(alias: SQL, sort: (typeof SORTS)[number]): SQL {
  switch (sort) {
    case '-name': return sql`${alias}.slug DESC`;
    case '-cve_count': return sql`COALESCE(c.cve_count, 0) DESC, ${alias}.slug`;
    case '-kev_count': return sql`COALESCE(c.kev_count, 0) DESC, COALESCE(c.cve_count, 0) DESC, ${alias}.slug`;
    default: return sql`${alias}.slug`;
  }
}

// Slugs are stored lowercase, so lowering the path value makes matching case-insensitive and
// still uses the unique indexes.
async function findVendor(db: any, name: string) {
  const { rows } = await db.execute(sql`SELECT ${VENDOR_COLUMNS} FROM ${VENDOR_FROM} WHERE ve.slug = ${name.toLowerCase()}`);
  return rows[0] ?? null;
}
async function findProduct(db: any, vendor: string, product: string) {
  const { rows } = await db.execute(sql`
    SELECT ${PRODUCT_COLUMNS} FROM ${PRODUCT_FROM} WHERE ve.slug = ${vendor.toLowerCase()} AND p.slug = ${product.toLowerCase()}
  `);
  return rows[0] ?? null;
}

const invalidQuery = (result: any, c: any) => {
  if (!result.success) return c.json(errorBody(c, 'validation_error', 'Some parameters are not valid.', validationDetails(result.error.issues)), 400) as any;
};
const tooDeep = (c: any) => c.json(errorBody(c, 'validation_error', `Pages can reach the first ${MAX_OFFSET.toLocaleString('en')} results. Narrow the search to see more.`, { fields: [{ field: 'page', message: 'Too deep' }] }), 400);
const unknownVendor = (c: any, name: string) => c.json(errorBody(c, 'not_found', `No vendor "${name}". Vendor names are CPE names such as microsoft or palo_alto_networks; search with GET /vendors?search=.`), 404);
const unknownProduct = (c: any, name: string, product: string) => c.json(errorBody(c, 'not_found', `No product "${product}" for vendor "${name}". List them with GET /vendors/${name}/products.`), 404);

export function registerVendorRoutes(v1: OpenAPIHono<ApiEnv>) {
  v1.openapi(routes.vendors, async c => {
    const q = c.req.valid('query');
    if (pageTooDeep(q)) return tooDeep(c) as any;
    const filter = searchFilter(sql`ve`, q.search);
    const where = filter ? sql`WHERE ${filter}` : sql``;
    const db = getDb();
    const [{ rows }, { rows: counted }] = await Promise.all([
      db.execute(sql`SELECT ${VENDOR_COLUMNS} FROM ${VENDOR_FROM} ${where} ORDER BY ${orderBy(sql`ve`, q.sort)} LIMIT ${q.page_size} OFFSET ${offsetOf(q)}`),
      // Counts vendors, not CVEs: at most 17,000 narrow rows, and an index scan with a search.
      db.execute(sql`SELECT count(*)::int AS n FROM vendors ve ${where}`),
    ]);
    c.header('Cache-Control', 'private, max-age=600');
    return c.json(listEnvelope(c, q, CATALOG_PARAMS, Number(counted[0].n), rows.map(serializeVendor)), 200);
  }, invalidQuery);

  v1.openapi(routes.vendor, async c => {
    const { name } = c.req.valid('param');
    const vendor = await findVendor(getDb(), name);
    if (!vendor) return unknownVendor(c, name) as any;
    c.header('Cache-Control', 'private, max-age=600');
    return c.json(serializeVendor(vendor), 200);
  });

  v1.openapi(routes.vendorCves, async c => {
    const { name } = c.req.valid('param');
    const vendor = await findVendor(getDb(), name);
    if (!vendor) return unknownVendor(c, name) as any;
    return listCves(c, { ...c.req.valid('query'), vendor: vendor.slug }, VENDOR_CVES_PARAMS) as any;
  }, invalidQuery);

  v1.openapi(routes.products, async c => {
    const { name } = c.req.valid('param');
    const q = c.req.valid('query');
    if (pageTooDeep(q)) return tooDeep(c) as any;
    const db = getDb();
    const vendor = await findVendor(db, name);
    if (!vendor) return unknownVendor(c, name) as any;
    const filters = [sql`p.vendor_id = ${vendor.id}`, searchFilter(sql`p`, q.search)].filter(Boolean) as SQL[];
    const where = sql`WHERE ${sql.join(filters, sql` AND `)}`;
    const [{ rows }, { rows: counted }] = await Promise.all([
      db.execute(sql`SELECT ${PRODUCT_COLUMNS} FROM ${PRODUCT_FROM} ${where} ORDER BY ${orderBy(sql`p`, q.sort)} LIMIT ${q.page_size} OFFSET ${offsetOf(q)}`),
      q.search
        ? db.execute(sql`SELECT count(*)::int AS n FROM products p ${where}`)
        : Promise.resolve({ rows: [{ n: vendor.product_count ?? 0 }] }),
    ]);
    c.header('Cache-Control', 'private, max-age=600');
    return c.json(listEnvelope(c, q, CATALOG_PARAMS, Number(counted[0].n), rows.map(serializeProduct)), 200);
  }, invalidQuery);

  v1.openapi(routes.product, async c => {
    const { name, product } = c.req.valid('param');
    const row = await findProduct(getDb(), name, product);
    if (!row) return unknownProduct(c, name, product) as any;
    c.header('Cache-Control', 'private, max-age=600');
    return c.json(serializeProduct(row), 200);
  });

  v1.openapi(routes.productCves, async c => {
    const { name, product } = c.req.valid('param');
    const row = await findProduct(getDb(), name, product);
    if (!row) return unknownProduct(c, name, product) as any;
    return listCves(c, { ...c.req.valid('query'), product: `${row.vendor_slug}:${row.slug}` }, PRODUCT_CVES_PARAMS) as any;
  }, invalidQuery);
}
