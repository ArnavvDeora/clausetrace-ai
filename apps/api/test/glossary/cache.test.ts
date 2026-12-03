import { describe, it, expect } from 'vitest';
import { applyAliases } from '@clausetrace/nlp';
import { createGlossaryCache, EMPTY_GLOSSARY, FAILURE_BACKOFF_MS } from '../../src/glossary/cache.js';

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
  it('backs off after a failed load instead of reloading and logging on every line', async () => {
    let clock = 0;
    let calls = 0;
    const errors: unknown[] = [];
    const cache = createGlossaryCache({
      load: async () => {
        calls++;
        throw new Error('db down');
      },
      now: () => clock,
      onError: (e) => errors.push(e),
    });
    cache.get('a');
    await flush();
    for (let i = 0; i < 20; i++) cache.get('a');
    await flush();
    expect(calls).toBe(1);
    expect(errors).toHaveLength(1);
    clock = FAILURE_BACKOFF_MS + 1;
    cache.get('a');
    await flush();
    expect(calls).toBe(2);
  });

  it('keeps only the 50 most-used accepted terms in the repair dictionary, and all spelling rules', async () => {
    const rows = Array.from({ length: 80 }, (_, i) => ({ term: `Term${String(i).padStart(3, '0')}`, soundsLike: [`spelled ${i} wrong`] }));
    const cache = createGlossaryCache({ load: async () => rows });
    const g = await cache.refresh('a');
    expect(g.terms).toEqual(rows.slice(0, 50).map((r) => r.term));
    expect(g.rules).toHaveLength(80);
  });
});
