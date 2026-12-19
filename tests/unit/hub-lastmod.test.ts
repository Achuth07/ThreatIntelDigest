import { describe, expect, it } from 'vitest';
import { refreshHubStats, unchangedSince } from '../../server/services/hub-data';

// WHA-109: vendor, CWE and product hubs feed the sitemap's <lastmod> from updated_at. The refresh
// rebuilds the tables every day, so a row must keep its old date unless its figures changed.

const OLD = new Date('2026-11-03T04:00:00Z');

type Call = { text: string; values: unknown[] };

function fakeClient(prev: { vendors: any[]; cwes: any[]; products: any[] }) {
  const calls: Call[] = [];
  const client: any = (strings: TemplateStringsArray, ...values: unknown[]) => {
    const text = strings.join('?').replace(/\s+/g, ' ').trim();
    if (/^(DELETE|INSERT)/.test(text)) {
      calls.push({ text, values });
      return { text, values };
    }
    if (text.includes('FROM vendor_stats')) return Promise.resolve(prev.vendors);
    if (text.includes('FROM cwe_stats')) return Promise.resolve(prev.cwes);
    if (text.includes('FROM product_stats')) return Promise.resolve(prev.products);
    if (text.includes('jsonb_array_elements_text(vendors) AS v GROUP BY v ORDER')) return Promise.resolve([{ vendor: 'acme', n: 50 }, { vendor: 'globex', n: 41 }, { vendor: 'initech', n: 30 }]);
    if (text.includes("LIKE 'CWE-%' GROUP BY w ORDER")) return Promise.resolve([{ id: 'CWE-79', n: 20 }, { id: 'CWE-89', n: 12 }]);
    if (text.includes('known_exploited_vulnerabilities') && text.includes('HAVING')) return Promise.resolve([{ vendor_project: 'Acme', product: 'Widget', n: 7 }, { vendor_project: 'Acme', product: 'Gadget', n: 6 }]);
    return Promise.resolve([]); // KEV by vendor and weakness, vendor/weakness pairs
  };
  client.transaction = async (statements: unknown[]) => statements;
  return { client, calls };
}

const stampOf = (calls: Call[], table: string, key: string) => {
  const call = calls.find((c) => c.text.startsWith(`INSERT INTO ${table}`) && c.values[0] === key);
  expect(call, `${table} ${key}`).toBeTruthy();
  return call!.values[call!.values.length - 1];
};

describe('unchangedSince', () => {
  it('returns the old date only for an existing row whose figures are the same', () => {
    expect(unchangedSince({ updated_at: OLD }, true)).toBe(OLD.toISOString());
    expect(unchangedSince({ updated_at: OLD }, false)).toBeNull();
    expect(unchangedSince(undefined, true)).toBeNull();
    expect(unchangedSince({ updated_at: null }, true)).toBeNull();
    expect(unchangedSince({ updated_at: 'not a date' }, true)).toBeNull();
  });
});

describe('hub stats keep their date unless the numbers change (WHA-109)', () => {
  it('stamps only the hubs whose counts moved or that are new', async () => {
    const { client, calls } = fakeClient({
      vendors: [
        { k: 'acme', cve_count: 50, kev_count: 0, updated_at: OLD }, // same
        { k: 'globex', cve_count: 40, kev_count: 0, updated_at: OLD }, // 41 now
      ], // initech is new
      cwes: [
        { k: 'CWE-79', cve_count: 20, kev_count: 0, top_vendors: [], updated_at: OLD }, // same
        { k: 'CWE-89', cve_count: 11, kev_count: 0, top_vendors: [], updated_at: OLD }, // 12 now
      ],
      products: [
        { k: 'acme/widget', kev_count: 7, updated_at: OLD }, // same
        { k: 'acme/gadget', kev_count: 5, updated_at: OLD }, // 6 now
      ],
    });
    const result = await refreshHubStats(client);
    expect(result).toEqual({ vendors: 3, cwes: 2, products: 2 });

    expect(stampOf(calls, 'vendor_stats', 'acme')).toBe(OLD.toISOString());
    expect(stampOf(calls, 'vendor_stats', 'globex')).toBeNull();
    expect(stampOf(calls, 'vendor_stats', 'initech')).toBeNull();
    expect(stampOf(calls, 'cwe_stats', 'CWE-79')).toBe(OLD.toISOString());
    expect(stampOf(calls, 'cwe_stats', 'CWE-89')).toBeNull();
    const products = calls.filter((c) => c.text.startsWith('INSERT INTO product_stats'));
    const byProduct = Object.fromEntries(products.map((c) => [c.values[1], c.values[c.values.length - 1]]));
    expect(byProduct.widget).toBe(OLD.toISOString());
    expect(byProduct.gadget).toBeNull();
  });

  it('writes the date with a now() fallback so a null never reaches the column', async () => {
    const { client, calls } = fakeClient({ vendors: [], cwes: [], products: [] });
    await refreshHubStats(client);
    for (const c of calls.filter((x) => x.text.startsWith('INSERT'))) expect(c.text).toContain('COALESCE(?::timestamptz, now())');
  });
});
