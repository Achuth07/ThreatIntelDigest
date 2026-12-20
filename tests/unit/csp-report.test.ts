import { describe, expect, it } from 'vitest';
import { MAX_VIOLATIONS_PER_REQUEST, parseCspReports, trimUrl } from '../../server/services/csp-report';

// WHA-112: CSP violation reports from both browser formats become short log records.

describe('parseCspReports', () => {
  it('reads the report-uri format (Firefox, Safari)', () => {
    const v = parseCspReports({
      'csp-report': {
        'document-uri': 'https://www.whatcyber.com/docs/reference?token=secret#x',
        'violated-directive': 'script-src-elem',
        'effective-directive': 'script-src-elem',
        'blocked-uri': 'https://cdn.example.com/lib.js?v=1',
        'source-file': 'https://www.whatcyber.com/assets/index.js',
        disposition: 'report',
      },
    });
    expect(v).toEqual([
      {
        directive: 'script-src-elem',
        blocked: 'https://cdn.example.com/lib.js',
        page: 'https://www.whatcyber.com/docs/reference',
        source: 'https://www.whatcyber.com/assets/index.js',
        disposition: 'report',
      },
    ]);
  });

  it('falls back to the first word of violated-directive', () => {
    const [v] = parseCspReports({ 'csp-report': { 'violated-directive': "script-src 'self'", 'blocked-uri': 'eval', 'document-uri': 'https://www.whatcyber.com/' } });
    expect(v.directive).toBe('script-src');
    expect(v.blocked).toBe('eval');
  });

  it('reads the Reporting API format (Chrome, Edge) and skips other report types', () => {
    const v = parseCspReports([
      { type: 'csp-violation', url: 'https://www.whatcyber.com/blog', body: { effectiveDirective: 'connect-src', blockedURL: 'https://x.example.com/a?b=c', documentURL: 'https://www.whatcyber.com/blog?q=1', disposition: 'report' } },
      { type: 'deprecation', body: { id: 'x' } },
    ]);
    expect(v).toEqual([{ directive: 'connect-src', blocked: 'https://x.example.com/a', page: 'https://www.whatcyber.com/blog', source: undefined, disposition: 'report' }]);
  });

  it('drops reports caused by browser extensions', () => {
    expect(parseCspReports({ 'csp-report': { 'effective-directive': 'script-src', 'blocked-uri': 'chrome-extension://abc/x.js' } })).toEqual([]);
    expect(parseCspReports([{ type: 'csp-violation', body: { effectiveDirective: 'script-src', blockedURL: 'inline', sourceFile: 'moz-extension://abc/c.js' } }])).toEqual([]);
  });

  it('ignores unknown shapes and caps how many violations one request can log', () => {
    expect(parseCspReports(null)).toEqual([]);
    expect(parseCspReports('text')).toEqual([]);
    expect(parseCspReports({ other: 1 })).toEqual([]);
    const many = Array.from({ length: 50 }, () => ({ type: 'csp-violation', body: { effectiveDirective: 'img-src', blockedURL: 'https://a.example.com/i.png' } }));
    expect(parseCspReports(many)).toHaveLength(MAX_VIOLATIONS_PER_REQUEST);
  });
});

describe('trimUrl', () => {
  it('keeps origin and path, drops query and fragment, and caps length', () => {
    expect(trimUrl('https://a.example.com/p?q=1#f')).toBe('https://a.example.com/p');
    expect(trimUrl('inline')).toBe('inline');
    expect(trimUrl(42)).toBe('');
    expect(trimUrl(`https://a.example.com/${'x'.repeat(500)}`).length).toBe(200);
  });
});
