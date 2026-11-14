import { describe, it, expect } from 'vitest';
import {
  classification,
  matchItems,
  keywordTypeBaseline,
  similarityRelationBaseline,
  percentile,
} from '../src/meetings.js';

describe('classification', () => {
  it('scores accuracy, per-class precision/recall and macro-F1, with the confusion matrix', () => {
    const r = classification(
      ['a', 'b', 'c'],
      ['a', 'a', 'b', 'b', 'c', 'c'],
      ['a', 'b', 'b', 'b', 'c', 'a'],
    );
    expect(r.accuracy).toBeCloseTo(4 / 6);
    expect(r.perClass.a).toMatchObject({ precision: 0.5, recall: 0.5 });
    expect(r.perClass.b.precision).toBeCloseTo(2 / 3);
    expect(r.perClass.b.recall).toBe(1);
    expect(r.perClass.c).toMatchObject({ precision: 1, recall: 0.5 });
    expect(r.confusion.a).toEqual({ a: 1, b: 1, c: 0 });
    expect(r.macroF1).toBeCloseTo((0.5 + 0.8 + 2 / 3) / 3);
  });

  it('gives a class nobody predicted zero precision, not a division by zero', () => {
    const r = classification(['a', 'b'], ['a', 'b'], ['a', 'a']);
    expect(r.perClass.b).toEqual({ precision: 0, recall: 0, f1: 0, support: 1 });
  });
});

describe('matchItems', () => {
  // A stand-in similarity: shared words over all words.
  const sim = (a: string, b: string) => {
    const x = new Set(a.toLowerCase().split(' '));
    const y = new Set(b.toLowerCase().split(' '));
    const shared = [...x].filter((w) => y.has(w)).length;
    return shared / new Set([...x, ...y]).size;
  };

  it('pairs each gold item with at most one prediction, best pairs first', () => {
    const r = matchItems(
      ['roll back the payments deploy', 'arun writes the postmortem'],
      ['roll back payments deploy', 'arun writes postmortem', 'order more coffee'],
      sim,
      0.5,
    );
    expect(r.truePositives).toBe(2);
    expect(r.precision).toBeCloseTo(2 / 3);
    expect(r.recall).toBe(1);
    expect(r.pairs.map((p) => p.gold)).toEqual(['roll back the payments deploy', 'arun writes the postmortem']);
  });

  it('does not let one prediction satisfy two gold items', () => {
    const r = matchItems(['fix the login bug', 'fix the login bug today'], ['fix the login bug'], sim, 0.5);
    expect(r.truePositives).toBe(1);
    expect(r.recall).toBe(0.5);
  });

  it('counts nothing predicted for nothing expected as perfect, not undefined', () => {
    expect(matchItems([], [], sim)).toMatchObject({ precision: 1, recall: 1, f1: 1 });
  });
});

describe('keywordTypeBaseline', () => {
  it('reads the obvious cues', () => {
    expect(keywordTypeBaseline('the checkout service is throwing 500 errors since the deploy, roll back')).toBe('incident');
    expect(keywordTypeBaseline('yesterday I finished the parser, today the tests, no blockers')).toBe('standup');
    expect(keywordTypeBaseline('for the sprint we decide scope and who owns the deadline')).toBe('planning');
    expect(keywordTypeBaseline('what if we tried something wild, crazy idea')).toBe('brainstorm');
  });

  it('falls back to brainstorm, the playbook default, when nothing matches', () => {
    expect(keywordTypeBaseline('hello everyone')).toBe('brainstorm');
  });
});

describe('similarityRelationBaseline', () => {
  it('calls similar decisions with different numbers an update, similar ones a contradiction, and the rest consistent', () => {
    expect(similarityRelationBaseline(0.8, 'cache TTL is 1 hour', 'cache TTL is 2 hours')).toBe('updates');
    expect(similarityRelationBaseline(0.8, 'use Redis for sessions', 'use Postgres for sessions')).toBe('contradicts');
    expect(similarityRelationBaseline(0.3, 'use Redis for sessions', 'hire a designer')).toBe('consistent');
  });
});

describe('percentile', () => {
  it('reads the nearest rank', () => {
    expect(percentile([5, 1, 3, 2, 4], 50)).toBe(3);
    expect(percentile([5, 1, 3, 2, 4], 95)).toBe(5);
    expect(percentile([], 50)).toBe(0);
  });
});
