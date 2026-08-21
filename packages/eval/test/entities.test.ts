import { describe, it, expect } from 'vitest';
import { scoreEntities, iou, type AnnotatedSpan } from '../src/index.js';

const span = (type: AnnotatedSpan['type'], start: number, end: number): AnnotatedSpan => ({
  type,
  start,
  end,
  value: 'x',
});

describe('iou', () => {
  it('is one for identical spans', () => {
    expect(iou(span('STACK_TRACE', 0, 10), span('STACK_TRACE', 0, 10))).toBe(1);
  });

  it('is zero for disjoint spans', () => {
    expect(iou(span('STACK_TRACE', 0, 5), span('STACK_TRACE', 5, 10))).toBe(0);
  });

  it('is the ratio of overlap to union', () => {
    // overlap 5..10 = 5; union 0..15 = 15; 5/15 = 0.333…
    expect(iou(span('STACK_TRACE', 0, 10), span('STACK_TRACE', 5, 15))).toBeCloseTo(1 / 3, 5);
  });
});

describe('scoreEntities — exact span types', () => {
  it('scores a perfect prediction as one', () => {
    const result = scoreEntities([
      { gold: [span('ERROR_CODE', 4, 12)], predicted: [span('ERROR_CODE', 4, 12)] },
    ]);
    expect(result.byType.ERROR_CODE).toMatchObject({
      truePositives: 1,
      falsePositives: 0,
      falseNegatives: 0,
      precision: 1,
      recall: 1,
      f1: 1,
    });
  });

  it('counts an off-by-one span as both a miss and a false alarm', () => {
    // Exact-span scoring, per §7.2. A near miss is not a hit.
    const result = scoreEntities([
      { gold: [span('ERROR_CODE', 4, 12)], predicted: [span('ERROR_CODE', 4, 11)] },
    ]);
    expect(result.byType.ERROR_CODE).toMatchObject({
      truePositives: 0,
      falsePositives: 1,
      falseNegatives: 1,
    });
  });

  it('counts a right span with the wrong type as both', () => {
    const result = scoreEntities([
      { gold: [span('ERROR_CODE', 0, 5)], predicted: [span('SERVICE_NAME', 0, 5)] },
    ]);
    expect(result.byType.ERROR_CODE?.falseNegatives).toBe(1);
    expect(result.byType.SERVICE_NAME?.falsePositives).toBe(1);
  });

  it('computes precision, recall and f1 from a hand-worked example', () => {
    // Three gold, two predicted, one of them correct.
    // precision = 1/2 = 0.5, recall = 1/3 = 0.333…, f1 = 2·0.5·0.333/(0.833) = 0.4
    const result = scoreEntities([
      {
        gold: [span('ERROR_CODE', 0, 5), span('ERROR_CODE', 10, 15), span('ERROR_CODE', 20, 25)],
        predicted: [span('ERROR_CODE', 0, 5), span('ERROR_CODE', 30, 35)],
      },
    ]);
    const score = result.byType.ERROR_CODE;
    expect(score?.precision).toBeCloseTo(0.5, 5);
    expect(score?.recall).toBeCloseTo(1 / 3, 5);
    expect(score?.f1).toBeCloseTo(0.4, 5);
  });

  it('does not let one prediction satisfy two gold spans', () => {
    const result = scoreEntities([
      {
        gold: [span('ERROR_CODE', 0, 5), span('ERROR_CODE', 0, 5)],
        predicted: [span('ERROR_CODE', 0, 5)],
      },
    ]);
    expect(result.byType.ERROR_CODE?.truePositives).toBe(1);
    expect(result.byType.ERROR_CODE?.falseNegatives).toBe(1);
  });

  it('aggregates across segments', () => {
    const result = scoreEntities([
      { gold: [span('ERROR_CODE', 0, 5)], predicted: [span('ERROR_CODE', 0, 5)] },
      { gold: [span('ERROR_CODE', 0, 5)], predicted: [] },
    ]);
    expect(result.byType.ERROR_CODE).toMatchObject({ truePositives: 1, falseNegatives: 1 });
    expect(result.byType.ERROR_CODE?.recall).toBeCloseTo(0.5, 5);
  });
});

describe('scoreEntities — stack traces', () => {
  it('accepts an overlapping stack trace at iou above a half', () => {
    // §7.2: STACK_TRACE is scored by overlap, because frame boundaries are arbitrary.
    const result = scoreEntities([
      { gold: [span('STACK_TRACE', 0, 100)], predicted: [span('STACK_TRACE', 10, 100)] },
    ]);
    expect(result.byType.STACK_TRACE?.truePositives).toBe(1);
  });

  it('rejects an overlapping stack trace below a half', () => {
    const result = scoreEntities([
      { gold: [span('STACK_TRACE', 0, 100)], predicted: [span('STACK_TRACE', 60, 100)] },
    ]);
    expect(result.byType.STACK_TRACE?.truePositives).toBe(0);
  });
});

describe('scoreEntities — degenerate cases', () => {
  it('reports zeroes rather than NaN when nothing was predicted', () => {
    const result = scoreEntities([{ gold: [span('ERROR_CODE', 0, 5)], predicted: [] }]);
    expect(result.byType.ERROR_CODE?.precision).toBe(0);
    expect(result.byType.ERROR_CODE?.f1).toBe(0);
  });

  it('reports zeroes rather than NaN when there was nothing to find', () => {
    const result = scoreEntities([{ gold: [], predicted: [span('ERROR_CODE', 0, 5)] }]);
    expect(result.byType.ERROR_CODE?.recall).toBe(0);
    expect(result.byType.ERROR_CODE?.f1).toBe(0);
  });

  it('handles an empty benchmark', () => {
    const result = scoreEntities([]);
    expect(result.micro).toMatchObject({ truePositives: 0, precision: 0, recall: 0, f1: 0 });
  });

  it('reports a micro average over every type', () => {
    const result = scoreEntities([
      {
        gold: [span('ERROR_CODE', 0, 5), span('SERVICE_NAME', 10, 15)],
        predicted: [span('ERROR_CODE', 0, 5), span('SERVICE_NAME', 10, 15)],
      },
    ]);
    expect(result.micro).toMatchObject({ truePositives: 2, precision: 1, recall: 1, f1: 1 });
  });
});
