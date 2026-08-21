import { z } from 'zod';

/**
 * The shape §5.5 guarantees, which is what the template fallback exists to keep true.
 * A validity rate below 1.0 means the guarantee broke, and that is the only thing
 * this number can tell you.
 */
const PostmortemShapeSchema = z.object({
  summary: z.string().min(1),
  symptoms: z.string().min(1),
  rootCause: z.string().min(1),
  resolution: z.string().min(1),
  timeline: z.array(z.object({ ts: z.string(), text: z.string() })),
  actionItems: z.array(z.string()),
  affectedServices: z.array(z.string()),
});

export interface ValiditySummary {
  rate: number;
  valid: number;
  total: number;
  /** The indexes that failed, so a failure can be looked at rather than counted. */
  invalid: number[];
}

export function schemaValidity(documents: unknown[]): ValiditySummary {
  if (documents.length === 0) return { rate: 1, valid: 0, total: 0, invalid: [] };

  const invalid = documents.flatMap((doc, index) =>
    PostmortemShapeSchema.safeParse(doc).success ? [] : [index],
  );
  const valid = documents.length - invalid.length;

  return { rate: valid / documents.length, valid, total: documents.length, invalid };
}

export interface JudgeCriterion {
  key: string;
  label: string;
  /** Asked of the judge and of the human, in the same words, or the two disagree
   *  about the question rather than about the document. */
  question: string;
}

export const JUDGE_CRITERIA: readonly JudgeCriterion[] = [
  {
    key: 'accuracy',
    label: 'Accuracy',
    question:
      'Does every factual claim in the document match what the transcript actually says? Score 1 if it contradicts the transcript, 5 if every claim is supported.',
  },
  {
    key: 'completeness',
    label: 'Completeness',
    question:
      'Does the document capture the symptoms, the cause and the fix that the call established? Score 1 if the main finding is missing, 5 if nothing important was left out.',
  },
  {
    key: 'actionability',
    label: 'Actionability',
    question:
      'Could an engineer who was not on the call act on this — are the action items specific enough to assign? Score 1 for platitudes, 5 for concrete work.',
  },
  {
    key: 'clarity',
    label: 'Clarity',
    question:
      'Is it readable at speed by someone under pressure, without jargon it never explains? Score 1 for confusing, 5 for plain.',
  },
  {
    key: 'grounding',
    label: 'Grounding',
    question:
      'Are the technical identifiers — error codes, services, files, endpoints — carried through exactly as spoken, with nothing invented? Score 1 if it invents identifiers, 5 if every one is faithful.',
  },
] as const;

export interface JudgedPostmortem {
  id: string;
  scores: Record<string, number>;
}

/**
 * Quadratic-weighted κ. The scores are ordinal: a judge that says 4 where a human
 * says 5 is nearly right, and unweighted agreement would call that exactly as wrong
 * as saying 1 — which would make a usable judge look like a broken one.
 */
export function weightedKappa(pairs: Array<[number, number]>, maxScore: number): number {
  if (pairs.length === 0) return 0;

  const n = pairs.length;
  const range = maxScore - 1;
  if (range <= 0) return 1;

  const weight = (a: number, b: number): number => ((a - b) / range) ** 2;

  const observed = pairs.reduce((sum, [a, b]) => sum + weight(a, b), 0) / n;

  // Expected disagreement under independence, from each rater's own distribution.
  let expected = 0;
  for (const [a] of pairs) {
    for (const [, b] of pairs) {
      expected += weight(a, b);
    }
  }
  expected /= n * n;

  // Both raters used one score throughout: they never disagreed, and reporting
  // perfect agreement is the honest reading of an otherwise undefined formula.
  if (expected === 0) return observed === 0 ? 1 : 0;

  return 1 - observed / expected;
}

export interface AgreementSummary {
  kappa: number;
  meanAbsoluteDifference: number;
  compared: number;
}

export interface JudgeAgreement extends AgreementSummary {
  byCriterion: Record<string, AgreementSummary>;
}

const MAX_SCORE = 5;

function summarise(pairs: Array<[number, number]>): AgreementSummary {
  if (pairs.length === 0) return { kappa: 0, meanAbsoluteDifference: 0, compared: 0 };
  return {
    kappa: weightedKappa(pairs, MAX_SCORE),
    meanAbsoluteDifference: pairs.reduce((sum, [a, b]) => sum + Math.abs(a - b), 0) / pairs.length,
    compared: pairs.length,
  };
}

/**
 * §7.4: "judge scores are validated against ~10 human-rated samples with the
 * agreement reported; an unvalidated judge is a number without meaning." So this
 * compares only the documents a human actually rated, and reports how few that was.
 */
export function judgeAgreement(
  judged: JudgedPostmortem[],
  human: JudgedPostmortem[],
): JudgeAgreement {
  const byId = new Map(judged.map((j) => [j.id, j.scores]));

  const overall: Array<[number, number]> = [];
  const perCriterion = new Map<string, Array<[number, number]>>();

  for (const rating of human) {
    const machine = byId.get(rating.id);
    if (machine === undefined) continue;

    for (const criterion of JUDGE_CRITERIA) {
      const a = machine[criterion.key];
      const b = rating.scores[criterion.key];
      if (typeof a !== 'number' || typeof b !== 'number') continue;

      overall.push([a, b]);
      perCriterion.set(criterion.key, [...(perCriterion.get(criterion.key) ?? []), [a, b]]);
    }
  }

  const byCriterion: Record<string, AgreementSummary> = {};
  for (const [key, pairs] of perCriterion) byCriterion[key] = summarise(pairs);

  // Documents compared, not scores: ten documents at five criteria is ten samples.
  const compared = human.filter((rating) => byId.has(rating.id)).length;

  return { ...summarise(overall), compared, byCriterion };
}
