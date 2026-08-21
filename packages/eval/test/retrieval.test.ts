import { describe, it, expect } from 'vitest';
import { recallAtK, reciprocalRank, summariseRetrieval } from '../src/index.js';

describe('recallAtK', () => {
  it('is one when every relevant document is in the top k', () => {
    expect(recallAtK(['a', 'b', 'c'], ['a', 'b'], 5)).toBe(1);
  });

  it('is a half when one of two relevant documents is in the top k', () => {
    expect(recallAtK(['a', 'x', 'y', 'z', 'w', 'b'], ['a', 'b'], 5)).toBe(0.5);
  });

  it('is zero when none are', () => {
    expect(recallAtK(['x', 'y'], ['a'], 5)).toBe(0);
  });

  it('respects k, so a hit at rank six does not count at five', () => {
    expect(recallAtK(['x', 'x', 'x', 'x', 'x', 'a'], ['a'], 5)).toBe(0);
  });

  it('is zero rather than NaN when nothing is relevant', () => {
    expect(recallAtK(['a'], [], 5)).toBe(0);
  });
});

describe('reciprocalRank', () => {
  it('is one when the first result is relevant', () => {
    expect(reciprocalRank(['a', 'b'], ['a'])).toBe(1);
  });

  it('is a third when the first relevant result is at rank three', () => {
    expect(reciprocalRank(['x', 'y', 'a'], ['a'])).toBeCloseTo(1 / 3, 5);
  });

  it('uses the first relevant result, not the best one', () => {
    expect(reciprocalRank(['b', 'a'], ['a', 'b'])).toBe(1);
  });

  it('is zero when nothing relevant was returned', () => {
    expect(reciprocalRank(['x', 'y'], ['a'])).toBe(0);
  });
});

describe('summariseRetrieval', () => {
  it('averages across queries, from a hand-worked example', () => {
    // Query one: relevant at rank 1 → recall 1, rr 1.
    // Query two: relevant at rank 3 → recall 1, rr 1/3.
    // mean recall = 1, mrr = (1 + 1/3) / 2 = 0.666…
    const summary = summariseRetrieval(
      [
        { ranked: ['a', 'x'], relevant: ['a'] },
        { ranked: ['x', 'y', 'b'], relevant: ['b'] },
      ],
      5,
    );
    expect(summary.recallAtK).toBeCloseTo(1, 5);
    expect(summary.mrr).toBeCloseTo(2 / 3, 5);
    expect(summary.queries).toBe(2);
  });

  it('reports zeroes for an empty benchmark rather than NaN', () => {
    expect(summariseRetrieval([], 5)).toEqual({ recallAtK: 0, mrr: 0, queries: 0 });
  });
});
