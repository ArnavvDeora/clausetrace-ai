import { describe, it, expect } from 'vitest';
import { fuse } from '../../src/retrieval/rrf.js';

describe('fuse', () => {
  it('ranks a document appearing in every arm above one appearing in a single arm', () => {
    const fused = fuse([
      { arm: 'entity', docs: [{ docId: 'a', score: 9 }] },
      {
        arm: 'lexical',
        docs: [
          { docId: 'a', score: 0.4 },
          { docId: 'b', score: 0.3 },
        ],
      },
      {
        arm: 'semantic',
        docs: [
          { docId: 'a', score: 0.9 },
          { docId: 'b', score: 0.8 },
        ],
      },
    ]);
    expect(fused[0].docId).toBe('a');
  });

  it('uses rank, not raw score, so incomparable arm scales do not distort the result', () => {
    // b wins the lexical arm outright; a's tiny raw entity score still counts as rank 1.
    const fused = fuse([
      { arm: 'entity', docs: [{ docId: 'a', score: 0.0001 }] },
      { arm: 'lexical', docs: [{ docId: 'b', score: 9999 }] },
    ]);
    expect(fused.map((f) => f.docId).sort()).toEqual(['a', 'b']);
    expect(fused[0].score).toBeCloseTo(fused[1].score, 10);
  });

  it('attaches the per-arm contribution and null where an arm did not rank the doc', () => {
    const fused = fuse([
      { arm: 'entity', docs: [{ docId: 'a', score: 5 }] },
      { arm: 'lexical', docs: [{ docId: 'b', score: 1 }] },
    ]);
    const a = fused.find((f) => f.docId === 'a');
    expect(a?.signals.entity).toBeCloseTo(1 / 61, 10);
    expect(a?.signals.lexical).toBeNull();
    expect(a?.signals.semantic).toBeNull();
  });

  it('gives a lower contribution to a lower rank', () => {
    const fused = fuse([
      {
        arm: 'lexical',
        docs: [
          { docId: 'a', score: 2 },
          { docId: 'b', score: 1 },
        ],
      },
    ]);
    expect(fused[0].signals.lexical).toBeGreaterThan(fused[1].signals.lexical ?? 0);
  });

  it('honours a custom k', () => {
    const fused = fuse([{ arm: 'entity', docs: [{ docId: 'a', score: 1 }] }], 1);
    expect(fused[0].score).toBeCloseTo(1 / 2, 10);
  });

  it('returns an empty list when no arm ranked anything', () => {
    expect(fuse([{ arm: 'entity', docs: [] }])).toEqual([]);
  });
});
