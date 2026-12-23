import { gzipSync } from 'node:zlib';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { useTestDb } from '../helpers/db.js';
import { ADMIN, OTHER_USER } from '../helpers/seed.js';
import { getDb } from '../../server/db.js';
import { addFollow, listFollows } from '../../server/follows.js';
import { createProject, ensureDefaultProject } from '../../server/projects.js';
import { applyImport, previewImport } from '../../server/tech-import/index.js';
import { ImportError, decodeUpload, parseCpe, parseCsv, parseImport, parsePurl } from '../../server/tech-import/parse.js';
import { IMPORT_MAX_BYTES } from '../../shared/tech-import.js';

// Importing technology from a file (WHA-89): reading each format, matching the catalog, and saving.

const testDb = useTestDb();
const db = () => getDb() as any;
const upload = (content: unknown) => gzipSync(typeof content === 'string' ? content : JSON.stringify(content)).toString('base64');
let project: string;
const preview = (content: unknown) => previewImport(db(), ADMIN.id, project, upload(content));
const apply = (mode: string, targets: unknown, userId = ADMIN.id) => applyImport(db(), userId, project, { mode, targets });
const product = (id: number) => ({ type: 'product', id });

beforeAll(async () => {
  await testDb.pg.exec(`
    INSERT INTO vendors (id, slug, display_name) VALUES (10, 'openjsf', 'OpenJS'), (11, 'roku', 'Roku'), (12, 'lodash', 'Lodash'), (13, 'openssl', 'OpenSSL'), (14, 'sfackler', 'Sfackler'), (15, 'microsoft', 'Microsoft'), (16, 'fasterxml', 'FasterXML'), (17, 'paloaltonetworks', 'Palo Alto Networks');
    INSERT INTO products (id, vendor_id, slug, display_name) VALUES (20, 10, 'express', 'Express'), (21, 11, 'express', 'Express'), (22, 12, 'lodash', 'Lodash'), (23, 13, 'openssl', 'OpenSSL'), (24, 14, 'openssl', 'Openssl'),
      (25, 15, 'exchange_server', 'Exchange Server'), (26, 15, 'windows_server_2019', 'Windows Server 2019'), (27, 2, 'log4j', 'Log4j'), (28, 16, 'jackson-databind', 'Jackson-databind'), (29, 17, 'pan-os', 'PAN-OS'), (30, 2, 'tomcat', 'Tomcat'), (31, 15, '.net\\+core', '.NET+Core');
    INSERT INTO products (id, vendor_id, slug, display_name) SELECT 1000 + n, 1, 'device_' || n, 'Device ' || n FROM generate_series(1, 60) n;`);
});
beforeEach(async () => { project = (await ensureDefaultProject(db(), ADMIN.id)).id; });

const SBOM = {
  bomFormat: 'CycloneDX', specVersion: '1.5', metadata: { component: { type: 'application', name: 'nagios_xi' } },
  components: [
    { type: 'library', name: 'log4j-core', group: 'org.apache.logging.log4j', purl: 'pkg:maven/org.apache.logging.log4j/log4j-core@2.14.1?type=jar',
      components: [{ type: 'library', name: 'log4j-api', purl: 'pkg:maven/org.apache.logging.log4j/log4j-api@2.14.1' }] },
    { type: 'library', name: 'jackson-databind', purl: 'pkg:maven/com.fasterxml.jackson.core/jackson-databind@2.9.0' },
    { type: 'library', name: 'express', purl: 'pkg:npm/express@4.17.1' },
    { type: 'library', name: 'lodash', purl: 'pkg:npm/lodash@4.17.15' }, { type: 'library', name: 'lodash', purl: 'pkg:npm/lodash@4.17.20' },
    { type: 'library', name: 'openssl', purl: 'pkg:deb/debian/openssl@3.0.11' },
    { type: 'library', name: 'openssl', purl: 'pkg:cargo/openssl@0.10' },
    { type: 'library', name: '@acme/express', purl: 'pkg:npm/%40acme/express@1.0.0' },
    { type: 'application', name: 'FortiOS', cpe: 'cpe:2.3:o:fortinet:fortios:7.0.1:*:*:*:*:*:*:*' },
    { type: 'library', name: 'left-pad', purl: 'pkg:npm/left-pad@1.3.0' }, { type: 'file', name: 'tomcat' },
  ],
};

describe('matching', () => {
  it('turns a CycloneDX SBOM into accurate matches', async () => {
    const result = await preview(SBOM);
    expect(result).toMatchObject({ format: 'cyclonedx', slots: 50, current: [] });
    expect(result.matched.map(m => [m.label, m.by]).sort()).toEqual([
      ['Apache Log4j', 'purl'], ['FasterXML Jackson-databind', 'purl'], ['Fortinet FortiOS', 'cpe'], ['Lodash Lodash', 'purl'], ['OpenJS Express', 'purl'], ['OpenSSL OpenSSL', 'purl'],
    ]);
    expect(result.matched.find(m => m.label === 'Apache Log4j')!.components).toEqual(['org.apache.logging.log4j/log4j-core', 'org.apache.logging.log4j/log4j-api']);
    // Another owner's package of the same name is never assumed to be the same product.
    expect(result.unmatched).toEqual(['@acme/express', 'left-pad']);
    expect(result.unsure.map(u => [u.component, u.candidates.map(c => c.id).sort()])).toEqual([['openssl', [23, 24]]]);
    expect(await listFollows(db(), ADMIN.id, project)).toEqual([]);
  });

  it('reads SPDX 2, GitHub exports and SPDX 3', async () => {
    const spdx = {
      spdxVersion: 'SPDX-2.3', documentDescribes: ['SPDXRef-root'], packages: [
        { SPDXID: 'SPDXRef-root', name: 'tomcat' },
        { SPDXID: 'SPDXRef-1', name: 'lodash', externalRefs: [{ referenceCategory: 'PACKAGE-MANAGER', referenceType: 'purl', referenceLocator: 'pkg:npm/lodash@4' }] },
        { SPDXID: 'SPDXRef-2', name: 'PAN-OS', supplier: 'Organization: Palo Alto Networks, Inc. (psirt@example.com)' },
      ],
    };
    const labels = async (content: unknown) => (await preview(content)).matched.map(m => m.label).sort();
    expect(await labels(spdx)).toEqual(['Lodash Lodash', 'Palo Alto Networks PAN-OS']);
    expect(await labels({ sbom: spdx })).toEqual(['Lodash Lodash', 'Palo Alto Networks PAN-OS']);
    expect(await labels({ '@graph': [{ type: 'software_Package', spdxId: 'a', name: 'lodash', software_packageUrl: 'pkg:npm/lodash@4' }] })).toEqual(['Lodash Lodash']);
  });

  it('reads CPE lists in both forms', async () => {
    const result = await preview('# servers\ncpe:2.3:a:apache:http_server:2.4.1:*:*:*:*:*:*:*\ncpe:/a:microsoft:.net%2bcore:3.1\ncpe:2.3:a:nobody:nothing:*:*:*:*:*:*:*:*\n');
    expect(result.format).toBe('cpe');
    expect(result.matched.map(m => m.id).sort((a, b) => a - b)).toEqual([2, 31]);
    expect(result.unmatched).toHaveLength(1);
  });

  it('reads CSV: exact names, similar names, vendors alone and unknown rows', async () => {
    const result = await preview('Vendor;Product;Owner\n"Apache Software Foundation";HTTP Server;Ops\nMicrosoft Corporation;Microsoft Exchange Server;IT\nMicrosoft;Windows Server;IT\nNagios;;Ops\nNobody;Nothing;x\n');
    expect(result.matched.map(m => [m.type, m.label]).sort()).toEqual([['product', 'Apache HTTP Server'], ['product', 'Microsoft Exchange Server'], ['vendor', 'Nagios']]);
    expect(result.unsure).toEqual([{ component: 'Microsoft Windows Server', candidates: expect.arrayContaining([expect.objectContaining({ id: 26 })]) }]);
    expect(result.unmatched).toEqual(['Nobody Nothing']);
  });

  it('treats a product name with no vendor as unsure', async () => {
    const result = await preview('express\ntomcat');
    expect(result.matched).toEqual([]);
    expect(result.unsure.map(u => u.component).sort()).toEqual(['express', 'tomcat']);
  });
});

describe('saving', () => {
  it('adds, and running the same import again changes nothing', async () => {
    await addFollow(db(), ADMIN.id, project, { type: 'product', target: '3' });
    expect(await apply('add', [product(20), product(27), product(20)])).toEqual({ added: 2, removed: 0, total: 3 });
    expect(await apply('add', [product(20), product(27)])).toEqual({ added: 0, removed: 0, total: 3 });
  });

  it('replaces only vendors and products, in this project only, keeping what is in both', async () => {
    const other = (await createProject(db(), ADMIN.id, { name: 'Other' })).id;
    await addFollow(db(), ADMIN.id, other, { type: 'product', target: '3' });
    const kept = await addFollow(db(), ADMIN.id, project, { type: 'product', target: '20' });
    await addFollow(db(), ADMIN.id, project, { type: 'product', target: '3' });
    await addFollow(db(), ADMIN.id, project, { type: 'kev', target: 'all' });
    expect(await apply('replace', [product(20), product(27)])).toEqual({ added: 1, removed: 1, total: 2 });
    const follows = await listFollows(db(), ADMIN.id, project);
    expect(follows.map(f => `${f.type}:${f.target}`).sort()).toEqual(['kev:all', 'product:20', 'product:27']);
    expect(follows.find(f => f.target === '20')!.id).toBe(kept.follow.id);
    expect(await listFollows(db(), ADMIN.id, other)).toHaveLength(1);
  });

  it('refuses to pass the plan limit, and then changes nothing', async () => {
    const other = (await createProject(db(), ADMIN.id, { name: 'Limit' })).id;
    await addFollow(db(), ADMIN.id, other, { type: 'product', target: '3' });
    await addFollow(db(), ADMIN.id, project, { type: 'product', target: '2' });
    expect((await preview(SBOM)).slots).toBe(49);
    const many = Array.from({ length: 50 }, (_, i) => product(1001 + i));
    await expect(apply('replace', many)).rejects.toMatchObject({ status: 409 });
    expect((await listFollows(db(), ADMIN.id, project)).map(f => f.target)).toEqual(['2']);
    expect(await apply('replace', many.slice(0, 49))).toEqual({ added: 49, removed: 1, total: 49 });
  });

  it('checks its input, and never touches another user', async () => {
    for (const targets of [[], 'x', [{ type: 'actor', id: 1 }], [{ type: 'product', id: '1' }], [null]]) await expect(apply('add', targets)).rejects.toMatchObject({ status: 400 });
    await expect(apply('merge', [product(20)])).rejects.toMatchObject({ status: 400 });
    await expect(apply('add', [product(999999)])).rejects.toMatchObject({ status: 404 });
    await addFollow(db(), ADMIN.id, project, { type: 'product', target: '3' });
    await apply('replace', [product(20)], OTHER_USER.id).catch(() => {});
    expect((await listFollows(db(), ADMIN.id, project)).map(f => f.target)).toEqual(['3']);
  });
});

describe('reading files', () => {
  it('rejects what it cannot read, with a reason', async () => {
    for (const [content, reason] of [['', /empty|Choose/], ['{"a":1}', /not a CycloneDX/], ['{oops', /not valid JSON/], ['<bom/>', /XML/], ['SPDXVersion: SPDX-2.3\n', /tag-value/], ['{"bomFormat":"CycloneDX"}', /No components/], ['\u0000\u0001', /not a text file/]] as const) {
      await expect(preview(content)).rejects.toMatchObject({ status: 400, message: expect.stringMatching(reason) });
    }
    await expect(previewImport(db(), ADMIN.id, project, undefined)).rejects.toMatchObject({ status: 400 });
  });
  it('stops a small file that unzips to a huge one', () => {
    expect(() => decodeUpload(gzipSync(Buffer.alloc(IMPORT_MAX_BYTES + 1, 32)).toString('base64'))).toThrow(/too large/);
  });
  it('limits the number of components, and survives deep nesting and odd values', () => {
    expect(() => parseImport(Array.from({ length: 10_001 }, (_, i) => `v${i},p${i}`).join('\n'))).toThrow(ImportError);
    // Built as text: JSON.stringify itself overflows the stack at this depth on Node 20.
    const nested = `${'{"name":"x","components":['.repeat(3000)}{"name":"x"}${',null,5]}'.repeat(3000)}`;
    expect(parseImport(`{"bomFormat":"CycloneDX","components":[${nested},{"name":7},{"name":"y","purl":3,"cpe":{}}]}`).components).toHaveLength(2);
  });
  it('parses names and rows', () => {
    expect(parsePurl('pkg:npm/%40babel/core@7.0.0?x=1#y')).toEqual({ type: 'npm', namespace: '@babel', name: 'core' });
    expect(parsePurl('pkg:npm/@babel/core@7.0.0')).toEqual({ type: 'npm', namespace: '@babel', name: 'core' });
    expect(parseCpe('cpe:2.3:a:joomla:joomla\\!:3:*:*:*:*:*:*:*')).toEqual({ vendor: 'joomla', product: 'joomla\\!' });
    expect(parseCpe('cpe:2.3:a:a\\:b:c:1:*:*:*:*:*:*:*')).toEqual({ vendor: 'a\\:b', product: 'c' });
    expect(parseCsv('a,"b, ""c""\nd",e\r\n\r\nf,g')).toEqual([['a', 'b, "c"\nd', 'e'], ['f', 'g']]);
  });
});
