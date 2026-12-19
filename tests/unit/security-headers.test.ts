import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// WHA-107: every response carries the basic security headers, and the full CSP runs in
// report-only mode until it has been watched in production.

const config = JSON.parse(readFileSync(new URL('../../vercel.json', import.meta.url), 'utf8'));
const siteWide = config.headers.find((block: any) => block.source === '/(.*)' && !block.has);
const header = (key: string) => siteWide?.headers.find((h: any) => h.key === key)?.value as string | undefined;
const directives = (policy: string) => Object.fromEntries(policy.split(';').map((d) => d.trim().split(/\s+/)).map(([name, ...values]) => [name, values]));

describe('security headers (WHA-107)', () => {
  it('applies to every path', () => {
    expect(siteWide).toBeDefined();
  });

  it('sends the enforced headers', () => {
    expect(header('X-Content-Type-Options')).toBe('nosniff');
    expect(header('Referrer-Policy')).toBe('strict-origin-when-cross-origin');
    expect(header('X-Frame-Options')).toBe('SAMEORIGIN');
    expect(header('Content-Security-Policy')).toBe("frame-ancestors 'self'");
    expect(header('Permissions-Policy')).toContain('camera=()');
  });

  it('uses a two-year HSTS that covers subdomains but is not preloaded', () => {
    const hsts = header('Strict-Transport-Security')!;
    expect(hsts).toMatch(/max-age=63072000/);
    expect(hsts).toMatch(/includeSubDomains/);
    // Preloading is hard to undo, so it is a separate, deliberate decision.
    expect(hsts).not.toMatch(/preload/);
  });

  it('keeps the full CSP report-only and allows what the site loads', () => {
    const csp = directives(header('Content-Security-Policy-Report-Only')!);
    expect(csp['default-src']).toEqual(["'self'"]);
    expect(csp['object-src']).toEqual(["'none'"]);
    expect(csp['script-src']).toContain('https://www.googletagmanager.com');
    expect(csp['style-src']).toContain('https://fonts.googleapis.com');
    expect(csp['font-src']).toContain('https://fonts.gstatic.com');
    for (const host of ['https://*.google-analytics.com', 'https://formspree.io', 'https://*.apicdn.sanity.io', 'https://api.whatcyber.com']) {
      expect(csp['connect-src']).toContain(host);
    }
    expect(csp['form-action']).toContain('https://formspree.io');
  });

  it('lists in connect-src every outside host the client fetches', () => {
    const sources = ['client/src/pages/contact.tsx', 'client/src/pages/report-bugs.tsx'].map((file) => readFileSync(new URL(`../../${file}`, import.meta.url), 'utf8'));
    const hosts = new Set(sources.flatMap((source) => [...source.matchAll(/fetch\(\s*['"`](https:\/\/[^/'"`]+)/g)].map((m) => m[1])));
    const connect = directives(header('Content-Security-Policy-Report-Only')!)['connect-src'];
    expect(hosts.size).toBeGreaterThan(0);
    for (const host of hosts) expect(connect).toContain(host);
  });
});
