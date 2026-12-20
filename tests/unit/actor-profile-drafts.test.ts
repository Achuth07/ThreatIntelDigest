import { describe, expect, it } from 'vitest';
import { ACTOR_PROFILES } from '../../client/src/lib/actor-profiles.js';
import { publishedProfile } from '../../client/src/lib/actor-profile.js';

// WHA-99: new profiles are drafts until a person reviews them, and drafts never reach production.

const DRAFTS = ['water-galura', 'indrik-spider', 'ta505', 'hafnium', 'medusa-group', 'leviathan'];

describe('actor profile drafts (WHA-99)', () => {
  it('are stored but not published', () => {
    for (const slug of DRAFTS) {
      const profile = ACTOR_PROFILES[slug];
      expect(profile, slug).toBeDefined();
      if (profile.reviewedOn) continue; // reviewed since; nothing to guard
      expect(publishedProfile(slug, false), slug).toBeNull();
      expect(publishedProfile(slug, true)?.draft, slug).toBe(true);
    }
  });

  it('cite the MITRE ATT&CK entry first and only https sources', () => {
    for (const [slug, profile] of Object.entries(ACTOR_PROFILES)) {
      expect(profile.sources[0].url, slug).toMatch(/^https:\/\/attack\.mitre\.org\/groups\/G\d{4}\/$/);
      for (const source of profile.sources) expect(new URL(source.url).protocol, `${slug}: ${source.url}`).toBe('https:');
    }
  });

  it('names Qilin on the Water Galura profile', () => {
    expect(ACTOR_PROFILES['water-galura'].summary).toContain('Qilin');
  });
});
