import { describe, expect, it, vi } from 'vitest';
import { useTestDb } from '../helpers/db.js';
import { SIGNUP_LIMITS, SITE_LIMITS, checkSiteRateLimit, clientIp, isExemptFromSiteLimit, limitsFor } from '../../server/services/site-rate-limit.js';

// Per-IP throttling for the site's internal API (WHA-41).

const testDb = useTestDb();

describe('site rate limit', () => {
  it('lets normal use through and blocks an IP over the per-minute limit', async () => {
    const perMinute = SITE_LIMITS[0].max;
    for (let i = 0; i < perMinute; i++) expect((await checkSiteRateLimit(testDb.db, '203.0.113.5')).blocked).toBe(false);
    const over = await checkSiteRateLimit(testDb.db, '203.0.113.5');
    expect(over.blocked).toBe(true);
    if (over.blocked) expect(over.retryAfter).toBeGreaterThan(0);
    // Another address is unaffected.
    expect((await checkSiteRateLimit(testDb.db, '203.0.113.6')).blocked).toBe(false);
  });

  it('counts separately from the v1 API', async () => {
    await checkSiteRateLimit(testDb.db, '198.51.100.20');
    const { rows } = await testDb.pg.query<{ bucket: string }>(`SELECT bucket FROM api_rate_limits`);
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every(r => r.bucket.startsWith('site-ip-'))).toBe(true);
    expect(rows.some(r => r.bucket.includes('198.51.100.20'))).toBe(false); // IPs are stored hashed
  });

  it('lets requests through when the counters cannot be written', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    await testDb.pg.exec('ALTER TABLE api_rate_limits RENAME TO api_rate_limits_off');
    try {
      expect((await checkSiteRateLimit(testDb.db, '203.0.113.7')).blocked).toBe(false);
      expect(logged).toHaveBeenCalled();
    } finally {
      logged.mockRestore();
      await testDb.pg.exec('ALTER TABLE api_rate_limits_off RENAME TO api_rate_limits');
    }
  });

  it('exempts preflights, cron jobs, feeds and sitemaps', () => {
    expect(isExemptFromSiteLimit('/api/kev', 'OPTIONS')).toBe(true);
    expect(isExemptFromSiteLimit('/api/cron/fetch-kev', 'GET')).toBe(true);
    expect(isExemptFromSiteLimit('/api/rss/whatcyber', 'GET')).toBe(true);
    expect(isExemptFromSiteLimit('/sitemap-cves.xml', 'GET')).toBe(true);
    expect(isExemptFromSiteLimit('/api/kev', 'GET')).toBe(false);
    expect(isExemptFromSiteLimit('/api/auth/email', 'POST')).toBe(false);
    // Routes that never touch Postgres are not counted, so they do not wake the database.
    expect(isExemptFromSiteLimit('/api/visitor-count', 'POST')).toBe(true);
    expect(isExemptFromSiteLimit('/api/map-data', 'GET')).toBe(true);
    expect(isExemptFromSiteLimit('/api/vulnerabilities/CVE-2024-3400/history', 'GET')).toBe(true);
    expect(isExemptFromSiteLimit('/api/vulnerabilities/CVE-2024-3400', 'GET')).toBe(false);
    expect(isExemptFromSiteLimit('/api/visitor-count/extra', 'GET')).toBe(false);
  });

  it('reads the client address from Vercel headers', () => {
    expect(clientIp({ 'x-real-ip': '192.0.2.1', 'x-forwarded-for': '10.0.0.1' })).toBe('192.0.2.1');
    expect(clientIp({ 'x-forwarded-for': '192.0.2.2, 10.0.0.1' })).toBe('192.0.2.2');
    expect(clientIp({})).toBe('unknown');
  });
});

describe('site rate limit without a database', () => {
  it('lets requests through when the connection cannot be opened', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const result = await checkSiteRateLimit(() => { throw new Error('DATABASE_URL environment variable is required'); }, '203.0.113.8');
      expect(result.blocked).toBe(false);
    } finally {
      logged.mockRestore();
    }
  });
});

describe('email sign-up limit (WHA-44)', () => {
  it('applies only to POST /api/auth/email/register', () => {
    expect(limitsFor('/api/auth/email/register', 'POST')).toEqual([...SITE_LIMITS, ...SIGNUP_LIMITS]);
    expect(limitsFor('/api/auth/email/register/', 'POST')).toEqual([...SITE_LIMITS, ...SIGNUP_LIMITS]);
    expect(limitsFor('/api/auth/email/login', 'POST')).toEqual(SITE_LIMITS);
    expect(limitsFor('/api/auth/email/register', 'GET')).toEqual(SITE_LIMITS);
  });

  it('blocks the sixth sign-up from one IP in an hour', async () => {
    const warned = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const limits = limitsFor('/api/auth/email/register', 'POST');
      for (let i = 0; i < 5; i++) expect((await checkSiteRateLimit(testDb.db, '203.0.113.40', limits)).blocked).toBe(false);
      expect((await checkSiteRateLimit(testDb.db, '203.0.113.40', limits)).blocked).toBe(true);
      expect(warned).toHaveBeenCalledWith(expect.stringContaining('signup-ip-hour'));
      // Other requests from the same address are not affected by the sign-up limit.
      expect((await checkSiteRateLimit(testDb.db, '203.0.113.40')).blocked).toBe(false);
    } finally {
      warned.mockRestore();
    }
  });
});
