import { describe, expect, it } from 'vitest';
import { FEED_HEADERS } from '../../server/services/feed-request.js';
import { CURATED_SOURCES } from '../../server/api-v1/lib/sources.js';

describe('news source requests', () => {
  it('say who we are instead of posing as a browser', () => {
    expect(FEED_HEADERS['User-Agent']).toContain('https://www.whatcyber.com');
    expect(FEED_HEADERS['User-Agent']).not.toMatch(/Mozilla|Chrome|Safari/);
  });

  it('list each curated source once, by name and by URL', () => {
    expect(new Set(CURATED_SOURCES.map(s => s.name)).size).toBe(CURATED_SOURCES.length);
    expect(new Set(CURATED_SOURCES.map(s => s.url)).size).toBe(CURATED_SOURCES.length);
  });
});
