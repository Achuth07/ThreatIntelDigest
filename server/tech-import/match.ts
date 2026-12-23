import { sql, type SQL } from 'drizzle-orm';
import { nameScore } from '../services/catalog.js';
import type { ImportCandidate, MatchedTechnology, UnsureTechnology } from '../../shared/tech-import.js';
import { parseCpe, type Component, type Purl } from './parse.js';

// Matches components to the vendor and product catalog (WHA-89): by CPE, then package URL, then
// name. Only a match that names both the vendor and the product counts as matched. A product name
// on its own is "unsure", because the same name is often used by different vendors: the catalog has
// Express from OpenJS and from Roku.

interface Executor { execute(query: SQL): Promise<{ rows: any[] }> }
interface ProductRow { id: number; slug: string; label: string; vendor: string; cves: number }

// Packages whose catalog entry cannot be worked out from the package's own name and namespace.
// Every target was checked against the production catalog on 23 December 2026.
const ALIASES: Record<string, string> = {
  'npm/express': 'openjsf:express', 'npm/react': 'facebook:react', 'npm/minimist': 'substack:minimist', 'npm/semver': 'npmjs:semver',
  'npm/next': 'vercel:next.js', 'npm/node': 'nodejs:node.js', 'npm/jquery': 'jquery:jquery', 'npm/moment': 'momentjs:moment', 'npm/ws': 'ws_project:ws',
  'npm/tar': 'isaacs:tar', 'npm/handlebars': 'handlebarsjs:handlebars', 'npm/jsonwebtoken': 'auth0:jsonwebtoken', 'npm/underscore': 'underscorejs:underscore',
  'npm/ip': 'fedorindutny:ip', 'npm/glob-parent': 'gulpjs:glob-parent', 'npm/ms': 'vercel:ms',
  'npm/undici': 'nodejs:undici', 'npm/hono': 'hono:hono', 'npm/fast-xml-parser': 'naturalintelligence:fast-xml-parser', 'npm/follow-redirects': 'follow-redirects_project:follow-redirects',
  'npm/picomatch': 'jonschlinkert:picomatch', 'npm/brace-expansion': 'juliangruber:brace-expansion', 'npm/path-to-regexp': 'pillarjs:path-to-regexp',
  'pypi/starlette': 'encode:starlette', 'pypi/fastapi': 'tiangolo:fastapi', 'pypi/click': 'palletsprojects:click',
  'gem/rack': 'rack:rack', 'golang/k8s.io/kubernetes': 'kubernetes:kubernetes', 'maven/commons-io/commons-io': 'apache:commons_io', 'os/coreutils': 'gnu:coreutils',
  'pypi/requests': 'python:requests', 'pypi/urllib3': 'python:urllib3', 'pypi/pillow': 'python:pillow', 'pypi/setuptools': 'python:setuptools', 'pypi/pip': 'pypa:pip',
  'pypi/django': 'djangoproject:django', 'pypi/flask': 'palletsprojects:flask', 'pypi/jinja2': 'palletsprojects:jinja', 'pypi/werkzeug': 'palletsprojects:werkzeug',
  'pypi/cryptography': 'cryptography.io:cryptography', 'pypi/babel': 'pocoo:babel', 'pypi/tornado': 'tornadoweb:tornado', 'pypi/protobuf': 'google:protobuf',
  'gem/rails': 'rubyonrails:rails', 'golang/stdlib': 'golang:go', 'golang/github.com/gin-gonic/gin': 'gin-gonic:gin',
  'maven/org.springframework': 'vmware:spring_framework', 'maven/org.springframework.boot': 'vmware:spring_boot', 'maven/org.springframework.security': 'vmware:spring_security',
  'maven/org.yaml/snakeyaml': 'snakeyaml_project:snakeyaml', 'maven/net.minidev/json-smart': 'json-smart_project:json-smart',
  'os/curl': 'haxx:curl', 'os/libcurl': 'haxx:libcurl', 'os/libcurl4': 'haxx:libcurl', 'os/glibc': 'gnu:glibc', 'os/libc6': 'gnu:glibc', 'os/libc-bin': 'gnu:glibc', 'os/bash': 'gnu:bash', 'os/tar': 'gnu:tar',
  'os/nginx': 'f5:nginx_open_source', 'os/openssh': 'openbsd:openssh', 'os/openssh-client': 'openbsd:openssh', 'os/openssh-server': 'openbsd:openssh',
  'os/git': 'git-scm:git', 'os/linux': 'linux:linux_kernel', 'os/linux-kernel': 'linux:linux_kernel', 'os/kernel': 'linux:linux_kernel', 'os/libxml2': 'xmlsoft:libxml2',
  'os/xz': 'tukaani:xz', 'os/xz-utils': 'tukaani:xz', 'os/zlib1g': 'zlib:zlib', 'os/libssl3': 'openssl:openssl', 'os/libssl1.1': 'openssl:openssl', 'os/libexpat': 'libexpat_project:libexpat', 'os/libexpat1': 'libexpat_project:libexpat',
  'os/nodejs': 'nodejs:node.js', 'os/python3': 'python:python', 'os/golang': 'golang:go',
};
const OS_PACKAGES = new Set(['deb', 'rpm', 'apk', 'alpm', 'generic', 'conan']);

const MAX_CANDIDATES = 5;
const UNSURE_SCORE = 0.5;
// Shown only when nothing scores better: "NetScaler ADC" for netscaler_application_delivery_controller.
const WEAK_SCORE = 0.2;

const normal = (value: string) => value.toLowerCase().replace(/[^a-z0-9]+/g, '');
const escapeSlug = (value: string) => value.replace(/[^\w.\-]/g, '\\$&');
/** "HTTP Server" as the catalog might write it: http_server, http-server, httpserver. */
function slugs(value: string): string[] {
  const words = value.toLowerCase().trim();
  return [...new Set([words.replace(/[\s/]+/g, '_'), words.replace(/[\s_]+/g, '-'), words.replace(/-/g, '_').replace(/\s+/g, '_'), words.replace(/[\s_-]+/g, '')].map(escapeSlug))].filter(Boolean);
}
const COMPANY = /[,\s]+(inc|incorporated|llc|ltd|limited|corp|corporation|co|company|gmbh|ag|s\.?a|plc|(software )?foundation|project|systems|technologies)\.?$/i;
/** A vendor name and the same name without "Inc.", "Software Foundation" and so on. */
function vendorNames(value: string): string[] {
  const names = [value.trim()];
  for (let i = 0; i < 3; i++) {
    const shorter = names[names.length - 1].replace(COMPANY, '').trim();
    if (!shorter || shorter === names[names.length - 1]) break;
    names.push(shorter);
  }
  return names;
}
/** "org.apache.logging.log4j" -> apache, logging, log4j. */
const namespaceParts = (namespace: string) => namespace.replace(/^@/, '').split(/[./]/).filter(part => part && !['org', 'com', 'io', 'net', 'github', 'gitlab', 'www', 'x'].includes(part));

const kind = (purl: Purl) => (OS_PACKAGES.has(purl.type) ? 'os' : purl.type);
const aliasFor = (purl: Purl) => {
  const full = [kind(purl), kind(purl) === 'os' ? '' : purl.namespace, purl.name].filter(Boolean).join('/');
  return ALIASES[full] ?? (purl.type === 'maven' ? ALIASES[`maven/${purl.namespace}`] : undefined);
};

/** Products a package might be, by name, then by a namespace part its name starts with (log4j-core -> log4j). */
function purlProducts(purl: Purl): string[] {
  const parts = namespaceParts(purl.namespace).filter(part => purl.name.startsWith(part));
  return [...new Set([...slugs(purl.name), ...parts.flatMap(slugs)])];
}

export interface MatchResult { matched: MatchedTechnology[]; unsure: UnsureTechnology[]; unmatched: string[] }

export async function matchComponents(db: Executor, components: Component[]): Promise<MatchResult> {
  // 1. Every product and vendor any component could mean, in two queries.
  const productSlugs = new Set<string>(), vendorSlugs = new Set<string>();
  for (const c of components) {
    for (const cpe of c.cpes.map(parseCpe)) if (cpe) productSlugs.add(cpe.product);
    if (c.purl) {
      purlProducts(c.purl).forEach(slug => productSlugs.add(slug));
      const alias = aliasFor(c.purl);
      if (alias) productSlugs.add(alias.split(':')[1]);
    } else if (c.name) slugs(c.name).forEach(slug => productSlugs.add(slug));
    if (c.vendor) for (const name of vendorNames(c.vendor)) { slugs(name).forEach(slug => vendorSlugs.add(slug)); vendorSlugs.add(name.toLowerCase()); }
  }
  const json = (values: Iterable<string>) => JSON.stringify([...values]);
  const { rows: products } = await db.execute(sql`
    SELECT p.id, p.slug, p.display_name, v.slug AS vendor, v.display_name AS vendor_name, coalesce(c.cve_count, 0)::int AS cves
    FROM products p JOIN vendors v ON v.id = p.vendor_id LEFT JOIN product_cve_counts c ON c.product_id = p.id
    WHERE p.slug IN (SELECT jsonb_array_elements_text(${json(productSlugs)}::jsonb))`);
  const { rows: vendorRows } = vendorSlugs.size ? await db.execute(sql`
    SELECT v.id, v.slug, v.display_name, coalesce(c.cve_count, 0)::int AS cves
    FROM vendors v LEFT JOIN vendor_cve_counts c ON c.vendor_id = v.id
    WHERE v.slug IN (SELECT jsonb_array_elements_text(${json(vendorSlugs)}::jsonb)) OR lower(v.display_name) IN (SELECT jsonb_array_elements_text(${json(vendorSlugs)}::jsonb))`) : { rows: [] };

  const toProduct = (row: any): ProductRow => ({ id: row.id, slug: row.slug, vendor: row.vendor, label: `${row.vendor_name} ${row.display_name}`, cves: row.cves });
  const byKey = new Map<string, ProductRow>(), bySlug = new Map<string, ProductRow[]>();
  for (const product of products.map(toProduct)) {
    byKey.set(`${product.vendor}:${product.slug}`, product);
    bySlug.set(product.slug, [...(bySlug.get(product.slug) ?? []), product]);
  }
  const findVendor = (name: string | undefined) => {
    for (const option of name ? vendorNames(name) : []) {
      const hits = vendorRows.filter(v => normal(v.slug) === normal(option) || normal(v.display_name) === normal(option));
      if (hits.length) return hits.sort((a, b) => b.cves - a.cves)[0];
    }
    return undefined;
  };

  // 2. Decide each component.
  const matched = new Map<string, MatchedTechnology>();
  const unsure: UnsureTechnology[] = [], unmatched = new Set<string>();
  const display = (c: Component) => c.purl ? [c.purl.namespace, c.purl.name].filter(Boolean).join('/') : [c.vendor, c.name].filter(Boolean).join(' ');
  const accept = (c: Component, type: 'vendor' | 'product', hit: { id: number; label: string; cves: number }, by: MatchedTechnology['by']) => {
    const entry = matched.get(`${type}:${hit.id}`) ?? { type, id: hit.id, label: hit.label, cves: hit.cves, by, components: [] };
    if (!entry.components.includes(display(c))) entry.components.push(display(c));
    matched.set(`${type}:${hit.id}`, entry);
  };
  const suggest = (c: Component, options: ProductRow[]) => {
    const candidates: ImportCandidate[] = [...new Map(options.map(o => [o.id, o])).values()].slice(0, MAX_CANDIDATES)
      .map(o => ({ type: 'product', id: o.id, label: o.label, cves: o.cves }));
    if (!candidates.length) unmatched.add(display(c));
    else if (!unsure.some(u => u.component === display(c))) unsure.push({ component: display(c), candidates });
  };
  const byCves = (rows: ProductRow[]) => [...rows].sort((a, b) => b.cves - a.cves);
  // NVD names a vendor after its only product as "vite", "vitejs", "vitest.dev" or "qs_project".
  const namedAfter = (vendor: string, name: string) => ['', 'project', 'js', 'dev', 'org'].some(suffix => normal(vendor) === `${normal(name)}${suffix}`);
  const ownName = (p: ProductRow) => namedAfter(p.vendor, p.slug);

  const similar: { component: Component; vendor: any; options: ProductRow[] }[] = [];
  for (const c of components) {
    const cpe = c.cpes.map(parseCpe).map(p => p && byKey.get(`${p.vendor}:${p.product}`)).find(Boolean);
    // SBOM tools guess CPEs from the package name, so a known alias for the package is trusted first.
    const alias = c.purl && aliasFor(c.purl);
    const known = alias && byKey.get(alias);
    if (known) { accept(c, 'product', known, 'purl'); continue; }
    if (cpe) { accept(c, 'product', cpe, 'cpe'); continue; }

    if (c.purl) {
      const purl = c.purl;
      const parts = namespaceParts(purl.namespace);
      const options = purlProducts(purl).flatMap(slug => byCves(bySlug.get(slug) ?? []));
      const sameOwner = options.find(p => parts.some(part => namedAfter(p.vendor, part)));
      if (sameOwner) { accept(c, 'product', sameOwner, 'purl'); continue; }
      const own = options.filter(ownName);
      const unscoped = !purl.namespace || kind(purl) === 'os';
      // An unscoped package named like its vendor (lodash:lodash) is that product, if no other
      // vendor uses the name. Distribution packages are upstream projects, so there the name wins.
      if (unscoped && own.length === 1 && (options.length === 1 || kind(purl) === 'os')) { accept(c, 'product', own[0], 'purl'); continue; }
      // Another owner's scoped package only shares the name: @vercel/python is not Python.
      suggest(c, purl.namespace.startsWith('@') ? [] : options);
      continue;
    }

    const vendor = findVendor(c.vendor);
    if (!c.name) {
      if (vendor) accept(c, 'vendor', { id: vendor.id, label: vendor.display_name, cves: vendor.cves }, 'name');
      else unmatched.add(display(c));
      continue;
    }
    const named = slugs(c.name).flatMap(slug => byCves(bySlug.get(slug) ?? []));
    if (!vendor) { suggest(c, named); continue; }
    const exact = named.find(p => p.vendor === vendor.slug);
    if (exact) { accept(c, 'product', exact, 'name'); continue; }
    similar.push({ component: c, vendor, options: named });
  }

  // 3. The vendor is known but the product is not: look for similar names among its products.
  if (similar.length) {
    const words = (name: string, vendor: any) => name.toLowerCase().split(/[^a-z0-9]+/).filter(word => word.length > 1 && word !== vendor.slug);
    const wanted = similar.flatMap(({ component, vendor }) => words(component.name, vendor).map(word => ({ vendor: vendor.id, word })));
    const { rows } = await db.execute(sql`
      SELECT DISTINCT p.id, p.slug, p.display_name, v.slug AS vendor, v.display_name AS vendor_name, coalesce(c.cve_count, 0)::int AS cves
      FROM jsonb_to_recordset(${JSON.stringify(wanted)}::jsonb) AS w(vendor int, word text)
      JOIN products p ON p.vendor_id = w.vendor AND position(w.word IN lower(p.slug)) > 0
      JOIN vendors v ON v.id = p.vendor_id LEFT JOIN product_cve_counts c ON c.product_id = p.id
      LIMIT 20000`);
    const byVendor = new Map<string, ProductRow[]>();
    for (const row of rows.map(toProduct)) byVendor.set(row.vendor, [...(byVendor.get(row.vendor) ?? []), row]);
    for (const { component, vendor, options } of similar) {
      // "Microsoft Exchange Server" with the vendor Microsoft is "Exchange Server".
      const name = words(component.name, vendor).join(' ');
      const scored = (byVendor.get(vendor.slug) ?? []).map(p => ({ p, score: nameScore(name, p.slug) }));
      const same = scored.filter(s => s.score === 1).sort((a, b) => b.p.cves - a.p.cves)[0];
      if (same) { accept(component, 'product', same.p, 'name'); continue; }
      const ranked = scored.sort((a, b) => b.score - a.score || b.p.cves - a.p.cves);
      const close = ranked.filter(s => s.score >= UNSURE_SCORE).map(s => s.p);
      suggest(component, close.length ? close : options.length ? options : ranked.filter(s => s.score >= WEAK_SCORE).map(s => s.p));
    }
  }

  // A component matched one way in one place needs no second question about it.
  const settled = new Set([...matched.values()].flatMap(m => m.components));
  return {
    matched: [...matched.values()].sort((a, b) => b.cves - a.cves || a.label.localeCompare(b.label)),
    unsure: unsure.filter(u => !settled.has(u.component)).sort((a, b) => b.candidates[0].cves - a.candidates[0].cves),
    unmatched: [...unmatched].filter(name => !settled.has(name)).sort(),
  };
}
