import { describe, it, expect } from 'vitest';
import {
  cohensKappa,
  labelPairs,
  agreementOverOverlap,
  type BenchmarkSegment,
} from '../src/index.js';

const span = (type: BenchmarkSegment['entities'][number]['type'], start: number, end: number) => ({
  type,
  start,
  end,
  value: 'x',
});

const segment = (
  annotator: string,
  entities: BenchmarkSegment['entities'],
  id = 's-1',
): BenchmarkSegment => ({
  id,
  text: 'payment-svc is throwing ERR_5011',
  split: 'dev',
  annotator,
  entities,
});

describe('cohensKappa', () => {
  it('is one for perfect agreement', () => {
    expect(
      cohensKappa([
        ['A', 'A'],
        ['B', 'B'],
        ['A', 'A'],
      ]),
    ).toBeCloseTo(1, 5);
  });

  it('is zero when agreement is exactly what chance predicts', () => {
    // Both annotators say A half the time and B half the time, agreeing on half:
    // observed 0.5, expected 0.5·0.5 + 0.5·0.5 = 0.5, so κ = 0.
    expect(
      cohensKappa([
        ['A', 'A'],
        ['A', 'B'],
        ['B', 'A'],
        ['B', 'B'],
      ]),
    ).toBeCloseTo(0, 5);
  });

  it('is negative when agreement is worse than chance', () => {
    expect(
      cohensKappa([
        ['A', 'B'],
        ['B', 'A'],
        ['A', 'B'],
        ['B', 'A'],
      ]),
    ).toBeLessThan(0);
  });

  it('matches a hand-computed example', () => {
    // Ten items. Agree on 8 (6 A/A, 2 B/B); disagree on 2 (1 A/B, 1 B/A).
    // po = 0.8. Annotator one: A 7/10, B 3/10. Annotator two: A 7/10, B 3/10.
    // pe = 0.49 + 0.09 = 0.58. κ = (0.8 − 0.58) / (1 − 0.58) = 0.5238…
    const pairs: Array<[string, string]> = [
      ...Array.from({ length: 6 }, () => ['A', 'A'] as [string, string]),
      ...Array.from({ length: 2 }, () => ['B', 'B'] as [string, string]),
      ['A', 'B'],
      ['B', 'A'],
    ];
    expect(cohensKappa(pairs)).toBeCloseTo(0.5238, 3);
  });

  it('is zero for an empty comparison rather than NaN', () => {
    expect(cohensKappa([])).toBe(0);
  });

  it('is one when both annotators only ever use one label', () => {
    // Expected agreement is also one here, which makes κ undefined by formula;
    // reporting 1 is the honest reading — they never disagreed.
    expect(
      cohensKappa([
        ['A', 'A'],
        ['A', 'A'],
      ]),
    ).toBe(1);
  });
});

describe('labelPairs', () => {
  it('labels a span both annotators marked the same way', () => {
    const pairs = labelPairs(
      segment('aditi', [span('ERROR_CODE', 24, 32)]),
      segment('naman', [span('ERROR_CODE', 24, 32)]),
    );
    expect(pairs).toEqual([['ERROR_CODE', 'ERROR_CODE']]);
  });

  it('labels a span only one annotator marked as NONE for the other', () => {
    const pairs = labelPairs(segment('aditi', [span('ERROR_CODE', 24, 32)]), segment('naman', []));
    expect(pairs).toEqual([['ERROR_CODE', 'NONE']]);
  });

  it('captures a disagreement about type on the same span', () => {
    const pairs = labelPairs(
      segment('aditi', [span('ERROR_CODE', 0, 11)]),
      segment('naman', [span('SERVICE_NAME', 0, 11)]),
    );
    expect(pairs).toEqual([['ERROR_CODE', 'SERVICE_NAME']]);
  });

  it('considers every span either annotator marked', () => {
    const pairs = labelPairs(
      segment('aditi', [span('ERROR_CODE', 24, 32)]),
      segment('naman', [span('SERVICE_NAME', 0, 11)]),
    );
    expect(pairs).toHaveLength(2);
  });
});

describe('agreementOverOverlap', () => {
  it('scores only the segments both annotators covered', () => {
    const segments = [
      segment('aditi', [span('ERROR_CODE', 24, 32)], 's-1'),
      segment('naman', [span('ERROR_CODE', 24, 32)], 's-1'),
      segment('aditi', [span('ERROR_CODE', 24, 32)], 's-2'),
    ];
    const result = agreementOverOverlap(segments);
    expect(result.overlapping).toBe(1);
    expect(result.kappa).toBeCloseTo(1, 5);
  });

  it('reports zero overlap when no segment was double-annotated', () => {
    const result = agreementOverOverlap([segment('aditi', [], 's-1')]);
    expect(result.overlapping).toBe(0);
    expect(result.kappa).toBe(0);
  });

  it('names the annotators it compared, so the report can say who', () => {
    const segments = [segment('aditi', [], 's-1'), segment('naman', [], 's-1')];
    expect(agreementOverOverlap(segments).annotators.sort()).toEqual(['aditi', 'naman']);
  });
});
