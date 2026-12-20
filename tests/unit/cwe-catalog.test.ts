import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseCweXml } from '../../server/services/cwe-catalog.js';
import { normalizeCweId } from '../../server/api-v1/lib/cwe.js';

const XML = readFileSync(path.resolve(__dirname, '../fixtures/cwe-mini.xml'), 'utf8');
const entries = parseCweXml(XML);
const byId = (id: string) => entries.find(entry => entry.id === id)!;

describe('parseCweXml', () => {
  it('reads weaknesses, groupings and the two NVD placeholders, and leaves views out', () => {
    expect(entries.map(entry => entry.id).sort()).toEqual(
      ['CWE-264', 'CWE-287', 'CWE-320', 'CWE-707', 'CWE-74', 'CWE-79', 'NVD-CWE-Other', 'NVD-CWE-noinfo']);
    expect(byId('CWE-264')).toMatchObject({ kind: 'grouping', abstraction: null, status: 'Obsolete' });
    expect(byId('NVD-CWE-noinfo')).toMatchObject({ kind: 'nvd', name: 'Insufficient Information' });
  });

  it('keeps name, abstraction, status and a one-line description', () => {
    expect(byId('CWE-79')).toMatchObject({
      name: "Improper Neutralization of Input During Web Page Generation ('Cross-site Scripting')",
      kind: 'weakness', abstraction: 'Base', status: 'Stable',
      description: 'The product does not neutralize or incorrectly neutralizes user-controllable input before it is placed in output that is used as a web page.',
    });
  });

  it('takes parents from ChildOf in the research view only', () => {
    expect(byId('CWE-79').parents).toEqual(['CWE-74']);
    expect(byId('CWE-707').parents).toEqual([]);
  });

  it('groups weaknesses under their root ancestor', () => {
    expect(byId('CWE-79').group).toBe('Improper Neutralization');
    expect(byId('CWE-707').group).toBe('Improper Neutralization');
    // An unknown parent ends the walk at the entry itself.
    expect(byId('CWE-287').group).toBe('Improper Authentication');
    expect(byId('CWE-264').group).toBe('Grouping');
  });

  it('rejects text that is not a CWE catalog', () => {
    expect(() => parseCweXml('<html></html>')).toThrow(/Weakness_Catalog/);
  });
});

describe('normalizeCweId', () => {
  it.each([
    ['CWE-79', 'CWE-79'], ['cwe-79', 'CWE-79'], ['79', 'CWE-79'], ['0079', 'CWE-79'], [' 79 ', 'CWE-79'],
    ['NVD-CWE-noinfo', 'NVD-CWE-noinfo'], ['nvd-cwe-OTHER', 'NVD-CWE-Other'],
  ])('%s -> %s', (input, expected) => expect(normalizeCweId(input)).toBe(expected));

  it.each(['', 'XSS', 'CWE-', 'CWE-7x', '123456', 'NVD-CWE-', "79'; DROP TABLE x"])('rejects %j', input => expect(normalizeCweId(input)).toBeNull());
});
