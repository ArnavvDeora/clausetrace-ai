import { describe, it, expect } from 'vitest';
import {
  JUDGE_CRITERIA,
  schemaValidity,
  weightedKappa,
  judgeAgreement,
  type JudgedPostmortem,
} from '../src/index.js';

const complete = {
  summary: 'Checkout failed for eleven minutes',
  symptoms: 'ERR_5011 on every checkout call',
  rootCause: 'The pool was exhausted after a deploy',
  resolution: 'Rolled back and raised the ceiling',
  timeline: [{ ts: '2026-08-09T14:32:00.000Z', text: 'first alert' }],
  actionItems: ['Alert on pool saturation'],
  affectedServices: ['payment-svc'],
};

describe('schemaValidity', () => {
  it('is one when every document is well formed', () => {
    // §7.4 requires 100%, and the fallback is what guarantees it. A number below one
    // means the guarantee broke, which is the only thing this measures.
    expect(schemaValidity([complete, complete])).toEqual({ rate: 1, valid: 2, total: 2, invalid: [] });
  });

  it('catches a document missing a required field', () => {
    const { rootCause, ...missing } = complete;
    const result = schemaValidity([complete, missing]);
    expect(result.rate).toBe(0.5);
    expect(result.invalid).toHaveLength(1);
  });

  it('catches an empty required field, which is not the same as present', () => {
    expect(schemaValidity([{ ...complete, resolution: '' }]).rate).toBe(0);
  });

  it('accepts empty lists, because an incident can have no action items', () => {
    expect(schemaValidity([{ ...complete, actionItems: [], timeline: [] }]).rate).toBe(1);
  });

  it('reports one, not NaN, for nothing to check', () => {
    expect(schemaValidity([])).toEqual({ rate: 1, valid: 0, total: 0, invalid: [] });
  });
});

describe('JUDGE_CRITERIA', () => {
  it('names five criteria, as §7.4 requires', () => {
    expect(JUDGE_CRITERIA).toHaveLength(5);
  });

  it('gives each one a question a human could answer the same way', () => {
    for (const criterion of JUDGE_CRITERIA) {
      expect(criterion.question.length).toBeGreaterThan(20);
    }
  });
});

describe('weightedKappa', () => {
  it('is one for perfect agreement', () => {
    expect(
      weightedKappa(
        [
          [5, 5],
          [3, 3],
          [1, 1],
        ],
        5,
      ),
    ).toBeCloseTo(1, 5);
  });

  it('treats a near miss as better than a wild one', () => {
    // Ordinal scores: a judge that says 4 where a human says 5 is nearly right, and
    // unweighted agreement would call that exactly as wrong as saying 1.
    const near = weightedKappa(
      [
        [5, 4],
        [1, 1],
        [3, 3],
        [2, 2],
      ],
      5,
    );
    const far = weightedKappa(
      [
        [5, 1],
        [1, 1],
        [3, 3],
        [2, 2],
      ],
      5,
    );
    expect(near).toBeGreaterThan(far);
  });

  it('is around zero when the judge is guessing', () => {
    const kappa = weightedKappa(
      [
        [1, 5],
        [5, 1],
        [2, 4],
        [4, 2],
      ],
      5,
    );
    expect(kappa).toBeLessThan(0.2);
  });

  it('is zero rather than NaN for an empty comparison', () => {
    expect(weightedKappa([], 5)).toBe(0);
  });

  it('is one when both raters gave every item the same single score', () => {
    // Expected agreement is also perfect here, which makes the formula undefined.
    // They never disagreed, and reporting that is the honest reading.
    expect(
      weightedKappa(
        [
          [4, 4],
          [4, 4],
        ],
        5,
      ),
    ).toBe(1);
  });
});

describe('judgeAgreement', () => {
  const judged: JudgedPostmortem[] = [
    { id: 'a', scores: { accuracy: 4, completeness: 5, actionability: 3, clarity: 4, grounding: 5 } },
    { id: 'b', scores: { accuracy: 2, completeness: 2, actionability: 1, clarity: 3, grounding: 2 } },
  ];

  it('compares only the documents a human also rated', () => {
    const human: JudgedPostmortem[] = [
      { id: 'a', scores: { accuracy: 4, completeness: 5, actionability: 3, clarity: 4, grounding: 5 } },
    ];
    const result = judgeAgreement(judged, human);

    expect(result.compared).toBe(1);
    expect(result.kappa).toBeCloseTo(1, 5);
  });

  it('reports the mean absolute difference, which is readable without a statistics course', () => {
    const human: JudgedPostmortem[] = [
      { id: 'a', scores: { accuracy: 3, completeness: 5, actionability: 3, clarity: 4, grounding: 5 } },
    ];
    expect(judgeAgreement(judged, human).meanAbsoluteDifference).toBeCloseTo(0.2, 5);
  });

  it('reports nothing compared when no human has rated anything', () => {
    // An unvalidated judge is a number without meaning (§7.4), so this has to be
    // visible rather than defaulting to a flattering figure.
    expect(judgeAgreement(judged, [])).toMatchObject({ compared: 0, kappa: 0 });
  });

  it('scores each criterion separately as well as overall', () => {
    const human: JudgedPostmortem[] = [
      { id: 'a', scores: { accuracy: 1, completeness: 5, actionability: 3, clarity: 4, grounding: 5 } },
    ];
    const result = judgeAgreement(judged, human);
    expect(result.byCriterion.accuracy?.meanAbsoluteDifference).toBeCloseTo(3, 5);
    expect(result.byCriterion.clarity?.meanAbsoluteDifference).toBeCloseTo(0, 5);
  });
});
