import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

function fakeElement() {
  const attributes = new Set<string>(['data-handed-off', 'aria-hidden']);
  return {
    attributes,
    setAttribute: (name: string) => void attributes.add(name),
    removeAttribute: (name: string) => void attributes.delete(name),
    hasAttribute: (name: string) => attributes.has(name),
  };
}

describe('keeping the server copy when a page fails to load', () => {
  const location = { pathname: '/privacy' };
  let element: ReturnType<typeof fakeElement> | null;

  beforeEach(() => {
    vi.resetModules();
    location.pathname = '/privacy';
    element = fakeElement();
    vi.stubGlobal('window', { location });
    vi.stubGlobal('document', { getElementById: () => element });
  });
  afterEach(() => vi.unstubAllGlobals());

  it('brings a hidden copy back and protects it from the timer', async () => {
    const handoff = await import('../../client/src/lib/ssr-handoff');
    expect(handoff.canKeepSsrContent()).toBe(true);
    element!.attributes.delete('data-handed-off');
    handoff.keepSsrContent();
    handoff.hideSsrContent();
    expect([...element!.attributes]).toEqual(['data-kept']);
  });

  it('does not apply to another address', async () => {
    const handoff = await import('../../client/src/lib/ssr-handoff');
    location.pathname = '/terms';
    expect(handoff.canKeepSsrContent()).toBe(false);
  });

  it('does not apply without a server copy', async () => {
    const handoff = await import('../../client/src/lib/ssr-handoff');
    element = null;
    expect(handoff.canKeepSsrContent()).toBe(false);
  });
});
