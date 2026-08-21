import { describe, it, expect } from 'vitest';
import { levelForDepth, statusForLevel, COALESCE_LIMIT } from '../src/index.js';

describe('levelForDepth', () => {
  it('is level 0 for an idle queue', () => {
    expect(levelForDepth(0)).toBe(0);
  });

  it('is still level 0 at the threshold, which is ten', () => {
    // The boundaries are tested exactly: an off-by-one here silently changes when
    // the whole system starts degrading, and nothing else would catch it.
    expect(levelForDepth(10)).toBe(0);
  });

  it('is level 1 one past it', () => {
    expect(levelForDepth(11)).toBe(1);
  });

  it('is still level 1 at thirty', () => {
    expect(levelForDepth(30)).toBe(1);
  });

  it('is level 2 one past thirty', () => {
    expect(levelForDepth(31)).toBe(2);
  });

  it('stays at level 2 however deep it gets — level 3 is about failure, not depth', () => {
    expect(levelForDepth(5_000)).toBe(2);
  });
});

describe('statusForLevel', () => {
  it('reports OK at level 0, so the pill can go green again', () => {
    expect(statusForLevel(0)).toBe('OK');
  });

  it('reports DEGRADED for every working-but-reduced level', () => {
    expect([statusForLevel(1), statusForLevel(2), statusForLevel(3)]).toEqual([
      'DEGRADED',
      'DEGRADED',
      'DEGRADED',
    ]);
  });

  it('reports DOWN at level 4, which is ASR having stopped', () => {
    expect(statusForLevel(4)).toBe('DOWN');
  });
});

describe('COALESCE_LIMIT', () => {
  it('matches the depth at which coalescing starts', () => {
    // One batch should be able to clear the backlog that triggered it; a limit
    // below the threshold would leave the queue above it after every drain.
    expect(COALESCE_LIMIT).toBe(10);
  });
});
