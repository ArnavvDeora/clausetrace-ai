import { describe, it, expect } from 'vitest';
import {
  clampDays,
  wholeMinutes,
  mondayOf,
  fillWeeks,
  topSpeakers,
  completionRate,
  byType,
} from '../../src/analytics/compute.js';

describe('clampDays', () => {
  it('defaults to 30 for missing or non-numeric input', () => {
    expect(clampDays(undefined)).toBe(30);
    expect(clampDays('abc')).toBe(30);
    expect(clampDays(NaN)).toBe(30);
  });
  it('clamps to 1..365 and rounds', () => {
    expect(clampDays(0)).toBe(1);
    expect(clampDays(1000)).toBe(365);
    expect(clampDays('7')).toBe(7);
    expect(clampDays(7.6)).toBe(8);
  });
});

describe('wholeMinutes', () => {
  it('rounds seconds to minutes and never goes negative', () => {
    expect(wholeMinutes(null)).toBe(0);
    expect(wholeMinutes(-5)).toBe(0);
    expect(wholeMinutes(89)).toBe(1);
    expect(wholeMinutes(90)).toBe(2);
    expect(wholeMinutes(3600)).toBe(60);
  });
});

describe('mondayOf', () => {
  it('returns the Monday of that week', () => {
    expect(mondayOf('2026-11-22')).toBe('2026-11-16');
    expect(mondayOf('2026-11-16')).toBe('2026-11-16');
  });
});

describe('fillWeeks', () => {
  it('lists every week oldest first, keeping present counts and zero-filling the rest', () => {
    const rows = [{ weekStart: '2026-11-09', meetings: 3, decisions: 2, conflicts: 1 }];
    expect(fillWeeks(rows, '2026-11-01', '2026-11-22')).toEqual([
      { weekStart: '2026-10-26', meetings: 0, decisions: 0, conflicts: 0 },
      { weekStart: '2026-11-02', meetings: 0, decisions: 0, conflicts: 0 },
      { weekStart: '2026-11-09', meetings: 3, decisions: 2, conflicts: 1 },
      { weekStart: '2026-11-16', meetings: 0, decisions: 0, conflicts: 0 },
    ]);
  });
});

describe('topSpeakers', () => {
  it('sorts by words then name and computes share', () => {
    const out = topSpeakers([
      { speaker: 'B', words: 10, meetings: 1 },
      { speaker: 'A', words: 10, meetings: 2 },
      { speaker: 'C', words: 20, meetings: 3 },
    ]);
    expect(out.map((r) => r.speaker)).toEqual(['C', 'A', 'B']);
    expect(out[0]?.share).toBe(0.5);
    expect(out[1]?.share).toBe(0.25);
  });
  it('gives share 0 when there are no words', () => {
    expect(topSpeakers([{ speaker: 'A', words: 0, meetings: 1 }])[0]?.share).toBe(0);
  });
  it('folds the tail into one Others row, last', () => {
    const rows = Array.from({ length: 10 }, (_, i) => ({ speaker: `S${i}`, words: 10 - i, meetings: 1 }));
    const out = topSpeakers(rows, 8);
    expect(out).toHaveLength(9);
    // words 10..3 kept; 2 + 1 folded; total 55
    expect(out[8]).toEqual({ speaker: 'Others', words: 3, share: 3 / 55, meetings: null });
  });
  it('adds no Others row at or under the limit', () => {
    const rows = Array.from({ length: 8 }, (_, i) => ({ speaker: `S${i}`, words: 5, meetings: 1 }));
    expect(topSpeakers(rows).some((r) => r.speaker === 'Others')).toBe(false);
  });
});

describe('completionRate', () => {
  it('is null with nothing to complete, else done over total', () => {
    expect(completionRate(0, 0)).toBeNull();
    expect(completionRate(5, 8)).toBe(0.625);
  });
});

describe('byType', () => {
  it('counts per type, most first, ties by name', () => {
    expect(byType(['planning', 'standup', 'planning'])).toEqual([
      { type: 'planning', meetings: 2 },
      { type: 'standup', meetings: 1 },
    ]);
    expect(byType(['b', 'a'])).toEqual([
      { type: 'a', meetings: 1 },
      { type: 'b', meetings: 1 },
    ]);
  });
});
