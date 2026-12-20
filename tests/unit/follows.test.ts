import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { FOLLOW_INDUSTRIES, FOLLOW_TOPICS, checkFollow, fixedLabel } from '../../shared/follows';
import { termsPattern } from '../../server/follows';

// WHA-80: what can be followed, and how a follow request is checked.

describe('checkFollow', () => {
  it('accepts actor slugs, KEV options, topics and industries, normalising case', () => {
    expect(checkFollow('actor', ' apt29 ')).toEqual({ ok: true, type: 'actor', target: 'apt29' });
    expect(checkFollow('kev', 'ransomware')).toEqual({ ok: true, type: 'kev', target: 'ransomware' });
    expect(checkFollow('topic', 'cloud security')).toEqual({ ok: true, type: 'topic', target: 'Cloud Security' });
    expect(checkFollow('industry', 'HEALTHCARE')).toEqual({ ok: true, type: 'industry', target: 'Healthcare' });
  });

  it('rejects anything else', () => {
    for (const [type, target] of [
      ['vendor', 'apache'], ['actor', 'APT 29'], ['actor', '../x'], ['kev', 'some'], ['topic', 'Cooking'],
      ['industry', 'Farming'], ['actor', ''], ['actor', 42], [undefined, 'apt29'],
    ] as const) {
      expect(checkFollow(type, target).ok).toBe(false);
    }
  });

  it('labels KEV options in words', () => {
    expect(fixedLabel('kev', 'all')).toBe('All new KEV entries');
    expect(fixedLabel('topic', 'Malware')).toBe('Malware');
  });
});

describe('follow options', () => {
  it('offers the same topics as onboarding', () => {
    const onboarding = readFileSync(new URL('../../client/src/components/onboarding-flow.tsx', import.meta.url), 'utf8');
    const list = /const TOPICS = \[([\s\S]*?)\];/.exec(onboarding)![1];
    const topics = [...list.matchAll(/"([^"]+)"/g)].map(m => m[1]);
    expect(Object.keys(FOLLOW_TOPICS).sort()).toEqual(topics.sort());
  });

  it('offers exactly the industries that articles are tagged with', () => {
    const api = readFileSync(new URL('../../api/index.ts', import.meta.url), 'utf8');
    const start = api.indexOf('function extractTargetedIndustries');
    const body = api.slice(start, api.indexOf('\n}\n', start));
    const names = new Set([...body.matchAll(/^\s+"([A-Z][A-Za-z ]+)": \[/gm)].map(m => m[1]));
    expect([...FOLLOW_INDUSTRIES].sort()).toEqual([...names].sort());
  });
});

describe('termsPattern', () => {
  it('matches whole words only and escapes regex characters', () => {
    const pattern = termsPattern(['APT', 'C++']);
    expect(pattern).toBe('\\m(APT|C\\+\\+)\\M');
  });
});
