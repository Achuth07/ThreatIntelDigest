import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { CVE_TOTAL_FLOOR, CVE_TOTAL_LABEL } from '../../client/src/lib/site-stats';
import { STATIC_PAGE_META } from '../../client/src/lib/page-meta';
import { resolvePageHead } from '../../server/services/page-head';

const root = join(__dirname, '../..');
const noData = {} as never;

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sourceFiles(path);
    return /\.(ts|tsx)$/.test(name) ? [path] : [];
  });
}

describe('one CVE total across the site (WHA-104)', () => {
  it('is a round floor written the same way everywhere', () => {
    expect(CVE_TOTAL_FLOOR % 10_000).toBe(0);
    expect(CVE_TOTAL_LABEL).toBe('290,000+');
  });

  it('is what llms.txt says', () => {
    const llms = readFileSync(join(root, 'client/public/llms.txt'), 'utf8');
    expect(llms).toContain(`more than ${CVE_TOTAL_FLOOR.toLocaleString('en-US')} CVEs`);
  });

  it('is in the home page description and the server-rendered home page', async () => {
    expect(STATIC_PAGE_META['/'].description).toContain(`${CVE_TOTAL_LABEL} CVEs`);
    const head = await resolvePageHead('/', noData);
    expect(head.body).toContain(`${CVE_TOTAL_LABEL} CVEs`);
  });

  it('is never typed by hand in a page or the server', () => {
    const typed = /\b\d{3},\d{3}\+?\s+(CVEs|vulnerabilities)/;
    const offenders = [...sourceFiles(join(root, 'client/src')), ...sourceFiles(join(root, 'server'))]
      .filter((f) => !f.includes('/lib/docs/') && !f.includes('/lib/guides/'))
      .filter((f) => readFileSync(f, 'utf8').split('\n').some((line) => !/^\s*(\/\/|\/?\*)/.test(line) && typed.test(line)))
      .map((f) => f.replace(root, ''));
    expect(offenders).toEqual([]);
  });
});
