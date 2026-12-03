import { describe, it, expect } from 'vitest';
import { applyAliases } from '@clausetrace/nlp';
import { createGlossaryCache, EMPTY_GLOSSARY } from '../../src/glossary/cache.js';

const flush = () => new Promise((r) => setImmediate(r));

describe('glossary cache', () => {
  it('serves nothing until loaded, then the team’s terms and rules', async () => {
    const cache = createGlossaryCache({ load: async () => [{ term: 'cart', soundsLike: ['card'] }] });
    expect(cache.get('a')).toBe(EMPTY_GLOSSARY);
    await flush();
    const g = cache.get('a');
    expect(g.terms).toEqual(['cart']);
    expect(applyAliases('the card', g.rules)).toBe('the cart');
  });

  it('keeps each team’s spellings to that team', async () => {
    const cache = createGlossaryCache({
      load: async (org) => (org === 'a' ? [{ term: 'cart', soundsLike: ['card'] }] : []),
    });
    await cache.refresh('a');
    await cache.refresh('b');
    expect(applyAliases('the card', cache.get('b').rules)).toBe('the card');
  });

  it('reloads on refresh (an edit), and a slower older load never overwrites a newer one', async () => {
    const resolvers: Array<(v: Array<{ term: string; soundsLike: string[] }>) => void> = [];
    const cache = createGlossaryCache({ load: () => new Promise((r) => resolvers.push(r)) });
    const older = cache.refresh('a');
    const newer = cache.refresh('a');
    resolvers[1]!([{ term: 'New', soundsLike: [] }]);
    await newer;
    resolvers[0]!([{ term: 'Old', soundsLike: [] }]);
    await older;
    expect(cache.get('a').terms).toEqual(['New']);
  });

  it('reloads in the background once the entry is older than the TTL', async () => {
    let clock = 0;
    let version = 1;
    const cache = createGlossaryCache({ load: async () => [{ term: `v${version}`, soundsLike: [] }], ttlMs: 1000, now: () => clock });
    await cache.refresh('a');
    version = 2;
    clock = 1001;
    expect(cache.get('a').terms).toEqual(['v1']); // stale value served, reload started
    await flush();
    expect(cache.get('a').terms).toEqual(['v2']);
  });
});
