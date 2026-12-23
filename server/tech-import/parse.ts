import { gunzipSync } from 'node:zlib';
import { IMPORT_MAX_BYTES, IMPORT_MAX_COMPONENTS, type ImportFormat } from '../../shared/tech-import.js';

// Reads an SBOM, CPE list or CSV into a flat list of components (WHA-89). The file is only held in
// memory for the request: it is never stored or logged.

export class ImportError extends Error {}

export interface Component {
  name: string;
  vendor?: string;
  cpes: string[];
  purl?: Purl;
}
export interface Purl { type: string; namespace: string; name: string }

const TOO_BIG = `The file is too large. The limit is ${IMPORT_MAX_BYTES / 1024 / 1024} MB.`;
const text = (value: unknown): string | undefined => (typeof value === 'string' && value.trim() ? value.trim().slice(0, 300) : undefined);
const list = (value: unknown): any[] => (Array.isArray(value) ? value.filter(item => item && typeof item === 'object') : []);

/** Decodes the request's base64, unzips it if it is gzip, and returns its text. */
export function decodeUpload(base64: unknown): string {
  if (typeof base64 !== 'string' || !base64) throw new ImportError('Choose a file to import.');
  let bytes: Buffer = Buffer.from(base64, 'base64');
  if (bytes[0] === 0x1f && bytes[1] === 0x8b) {
    try {
      // The cap stops a small file that unzips to gigabytes.
      bytes = gunzipSync(bytes, { maxOutputLength: IMPORT_MAX_BYTES });
    } catch (error: any) {
      throw new ImportError(error?.code === 'ERR_BUFFER_TOO_LARGE' ? TOO_BIG : 'The file could not be unzipped.');
    }
  }
  if (bytes.length > IMPORT_MAX_BYTES) throw new ImportError(TOO_BIG);
  // Excel saves "Unicode text" as UTF-16.
  const content = bytes[0] === 0xff && bytes[1] === 0xfe ? bytes.toString('utf16le') : bytes.toString('utf8');
  if (content.slice(0, 2000).includes('\u0000')) throw new ImportError('This is not a text file. Upload a CycloneDX or SPDX JSON file, a CPE list or a CSV.');
  return content.replace(/^\uFEFF/, '').trim();
}

export function parsePurl(value: unknown): Purl | undefined {
  const match = typeof value === 'string' ? /^pkg:\/*([a-z0-9.+-]+)\/([^?#]+)/i.exec(value.trim()) : null;
  if (!match) return undefined;
  const decode = (part: string) => { try { return decodeURIComponent(part); } catch { return part; } };
  const segments = match[2].split('/').filter(Boolean);
  const last = segments.pop();
  // The version follows the last @, but a scoped npm name also starts with one.
  const name = last && decode(last.replace(/(?!^)@.*$/, ''));
  return name ? { type: match[1].toLowerCase(), namespace: segments.map(decode).join('/').toLowerCase(), name: name.toLowerCase() } : undefined;
}

/** Vendor and product slugs from a CPE 2.3 or 2.2 name, escaped the way the catalog stores them. */
export function parseCpe(value: unknown): { vendor: string; product: string } | undefined {
  if (typeof value !== 'string') return undefined;
  const cpe = value.trim();
  let vendor: string | undefined, product: string | undefined;
  if (/^cpe:2\.3:[aoh*]:/i.test(cpe)) {
    [, , , vendor, product] = cpe.split(/(?<!\\):/);
  } else if (/^cpe:\/[aoh]:/i.test(cpe)) {
    const slug = (part?: string) => {
      try { return part && decodeURIComponent(part).replace(/[^\w.\-]/g, '\\$&'); } catch { return undefined; }
    };
    const parts = cpe.split(':');
    vendor = slug(parts[2]); product = slug(parts[3]);
  }
  if (!vendor || !product || /^[*-]$/.test(vendor) || /^[*-]$/.test(product)) return undefined;
  return { vendor: vendor.toLowerCase(), product: product.toLowerCase() };
}

function fromCycloneDx(sbom: any): Component[] {
  const out: Component[] = [];
  // A stack rather than recursion: components can nest to any depth. metadata.component is the
  // application the SBOM describes, not something it uses, so it is left out.
  const stack = list(sbom.components).reverse();
  while (stack.length) {
    const item = stack.pop();
    stack.push(...list(item.components).reverse());
    const name = text(item.name);
    if (!name || item.type === 'file') continue;
    out.push({
      name,
      vendor: text(item.supplier?.name) ?? text(item.publisher),
      cpes: [item.cpe, ...list(item.evidence?.identity).filter(i => i.field === 'cpe').map(i => i.concludedValue)].filter(c => typeof c === 'string'),
      purl: parsePurl(item.purl),
    });
  }
  return out;
}

const organisation = (value: unknown) => text(value)?.replace(/^(Organization|Person|Tool):\s*/i, '').replace(/\s*\([^)]*@[^)]*\)$/, '').replace(/^NOASSERTION$/i, '') || undefined;

function fromSpdx2(sbom: any): Component[] {
  const described = new Set<string>([
    ...(Array.isArray(sbom.documentDescribes) ? sbom.documentDescribes : []),
    ...list(sbom.relationships).filter(r => r.relationshipType === 'DESCRIBES').map(r => r.relatedSpdxElement),
  ]);
  const packages = list(sbom.packages);
  // The packages the document describes are the product itself, unless they are all there is.
  const used = packages.filter(p => !described.has(p.SPDXID));
  return (used.length ? used : packages).flatMap(p => {
    const name = text(p.name);
    if (!name) return [];
    const refs = list(p.externalRefs);
    return [{
      name,
      vendor: organisation(p.supplier) ?? organisation(p.originator),
      cpes: refs.filter(r => /^cpe2[23]Type$/.test(r.referenceType) || /cpe2[23]Type$/.test(String(r.referenceType))).map(r => String(r.referenceLocator)),
      purl: parsePurl(refs.find(r => /purl$/.test(String(r.referenceType)))?.referenceLocator),
    }];
  });
}

function fromSpdx3(graph: any[]): Component[] {
  const roots = new Set<string>(graph.filter(e => e.type === 'software_Sbom' || e.type === 'SpdxDocument').flatMap(e => (Array.isArray(e.rootElement) ? e.rootElement : [])));
  const packages = graph.filter(e => e.type === 'software_Package');
  const used = packages.filter(p => !roots.has(p.spdxId));
  return (used.length ? used : packages).flatMap(p => {
    const name = text(p.name);
    const ids = list(p.externalIdentifier);
    return name ? [{
      name,
      cpes: ids.filter(i => /^cpe2[23]$/.test(i.externalIdentifierType)).map(i => String(i.identifier)),
      purl: parsePurl(p.software_packageUrl ?? ids.find(i => i.externalIdentifierType === 'packageUrl')?.identifier),
    }] : [];
  });
}

/** Rows of a CSV, with quoted fields. The separator is the one used most in the first line. */
export function parseCsv(content: string): string[][] {
  const firstLine = content.split(/\r?\n/, 1)[0];
  const separator = [',', ';', '\t'].sort((a, b) => firstLine.split(b).length - firstLine.split(a).length)[0];
  const rows: string[][] = [];
  let row: string[] = [], field = '', quoted = false;
  const endRow = () => { row.push(field.trim()); if (row.some(Boolean)) rows.push(row); row = []; field = ''; };
  for (let i = 0; i < content.length; i++) {
    const ch = content[i];
    if (quoted) {
      if (ch !== '"') field += ch;
      else if (content[i + 1] === '"') { field += '"'; i++; }
      else quoted = false;
    } else if (ch === '"' && !field.trim()) { quoted = true; field = ''; }
    else if (ch === separator) { row.push(field.trim()); field = ''; }
    else if (ch === '\n') endRow();
    else field += ch;
  }
  endRow();
  return rows;
}

const COLUMNS = {
  vendor: /^(vendor|vendor[ _]?name|manufacturer|publisher|supplier|maker|company)$/i,
  product: /^(product|product[ _]?name|name|software|software[ _]?name|application|app|component|package|technology|title)$/i,
  cpe: /^cpe(23|22|[ _]?(uri|name|string))?$/i,
  purl: /^(purl|package[ _]?url)$/i,
};

function fromCsv(content: string): Component[] {
  const rows = parseCsv(content);
  const find = (pattern: RegExp) => rows[0]?.findIndex(cell => pattern.test(cell)) ?? -1;
  let at = { vendor: find(COLUMNS.vendor), product: find(COLUMNS.product), cpe: find(COLUMNS.cpe), purl: find(COLUMNS.purl) };
  const hasHeader = Object.values(at).some(i => i >= 0);
  if (!hasHeader) at = rows.some(r => r.length > 1) ? { vendor: 0, product: 1, cpe: -1, purl: -1 } : { vendor: -1, product: 0, cpe: -1, purl: -1 };
  return rows.slice(hasHeader ? 1 : 0).flatMap(row => {
    const vendor = text(row[at.vendor]), product = text(row[at.product]);
    const purl = parsePurl(row[at.purl]);
    const cpe = text(row[at.cpe]);
    const name = product ?? purl?.name ?? cpe ?? '';
    // A row with only a vendor follows the vendor.
    return name || vendor ? [{ name, vendor, cpes: cpe ? [cpe] : [], purl }] : [];
  });
}

export function parseImport(content: string): { format: ImportFormat; components: Component[] } {
  if (!content) throw new ImportError('The file is empty.');
  let format: ImportFormat, found: Component[];
  if (content[0] === '{' || content[0] === '[') {
    let json: any;
    try { json = JSON.parse(content); } catch { throw new ImportError('The file is not valid JSON.'); }
    const sbom = json?.sbom?.spdxVersion ? json.sbom : json; // GitHub wraps its SPDX export in { "sbom": … }
    if (sbom?.bomFormat === 'CycloneDX') { format = 'cyclonedx'; found = fromCycloneDx(sbom); }
    else if (typeof sbom?.spdxVersion === 'string') { format = 'spdx'; found = fromSpdx2(sbom); }
    else if (Array.isArray(sbom?.['@graph'])) { format = 'spdx'; found = fromSpdx3(list(sbom['@graph'])); }
    else throw new ImportError('This JSON is not a CycloneDX or SPDX SBOM.');
  } else if (content[0] === '<') {
    throw new ImportError('XML is not supported. Export the SBOM as JSON instead.');
  } else if (/^(SPDXVersion:|SPDXID:)/m.test(content.slice(0, 2000))) {
    throw new ImportError('SPDX tag-value files are not supported. Export the SBOM as JSON instead.');
  } else if (/^cpe:/im.test(content) && content.split(/\r?\n/).every(line => !line.trim() || /^\s*(#|cpe:)/i.test(line))) {
    format = 'cpe';
    found = content.split(/\r?\n/).map(line => line.trim()).filter(line => /^cpe:/i.test(line)).map(line => ({ name: line.slice(0, 300), cpes: [line] }));
  } else {
    format = 'csv'; found = fromCsv(content);
  }

  // The same component appears once per version or location; the catalog has no versions.
  const seen = new Map<string, Component>();
  for (const c of found) {
    const cpes = [...new Set(c.cpes.map(parseCpe).filter(Boolean).map(p => `${p!.vendor}:${p!.product}`))];
    const key = JSON.stringify([c.name.toLowerCase(), c.vendor?.toLowerCase(), cpes, c.purl]);
    if (!seen.has(key)) seen.set(key, c);
    if (seen.size > IMPORT_MAX_COMPONENTS) throw new ImportError(`The file lists more than ${IMPORT_MAX_COMPONENTS.toLocaleString('en-US')} components. Split it into smaller files.`);
  }
  if (!seen.size) throw new ImportError('No components were found in the file.');
  return { format, components: [...seen.values()] };
}
