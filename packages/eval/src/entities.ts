import type { EntityType } from '@clausetrace/shared';
import type { AnnotatedSpan } from './dataset.js';

export interface Score {
  truePositives: number;
  falsePositives: number;
  falseNegatives: number;
  precision: number;
  recall: number;
  f1: number;
}

/** §7.2 scores stack traces by overlap: frame boundaries are a judgement call. */
const OVERLAP_TYPES: ReadonlySet<EntityType> = new Set(['STACK_TRACE']);
const MIN_IOU = 0.5;

export function iou(a: AnnotatedSpan, b: AnnotatedSpan): number {
  const overlap = Math.max(0, Math.min(a.end, b.end) - Math.max(a.start, b.start));
  const union = Math.max(a.end, b.end) - Math.min(a.start, b.start);
  return union === 0 ? 0 : overlap / union;
}

function matches(gold: AnnotatedSpan, predicted: AnnotatedSpan): boolean {
  if (gold.type !== predicted.type) return false;
  return OVERLAP_TYPES.has(gold.type)
    ? iou(gold, predicted) >= MIN_IOU
    : gold.start === predicted.start && gold.end === predicted.end;
}

function ratio(numerator: number, denominator: number): number {
  return denominator === 0 ? 0 : numerator / denominator;
}

function finalise(counts: { tp: number; fp: number; fn: number }): Score {
  const precision = ratio(counts.tp, counts.tp + counts.fp);
  const recall = ratio(counts.tp, counts.tp + counts.fn);
  return {
    truePositives: counts.tp,
    falsePositives: counts.fp,
    falseNegatives: counts.fn,
    precision,
    recall,
    f1: ratio(2 * precision * recall, precision + recall),
  };
}

/**
 * Greedy one-to-one matching: a prediction is consumed when it matches, so one
 * prediction cannot satisfy two gold spans. Anything unmatched on either side is
 * counted against the appropriate type.
 */
export function scoreEntities(
  pairs: Array<{ gold: AnnotatedSpan[]; predicted: AnnotatedSpan[] }>,
): { byType: Partial<Record<EntityType, Score>>; micro: Score } {
  const counts = new Map<EntityType, { tp: number; fp: number; fn: number }>();
  const bump = (type: EntityType, key: 'tp' | 'fp' | 'fn'): void => {
    const entry = counts.get(type) ?? { tp: 0, fp: 0, fn: 0 };
    entry[key] += 1;
    counts.set(type, entry);
  };

  for (const pair of pairs) {
    const unused = [...pair.predicted];

    for (const gold of pair.gold) {
      const index = unused.findIndex((p) => matches(gold, p));
      if (index === -1) {
        bump(gold.type, 'fn');
        continue;
      }
      unused.splice(index, 1);
      bump(gold.type, 'tp');
    }

    for (const spurious of unused) bump(spurious.type, 'fp');
  }

  const byType: Partial<Record<EntityType, Score>> = {};
  const total = { tp: 0, fp: 0, fn: 0 };

  for (const [type, entry] of counts) {
    byType[type] = finalise(entry);
    total.tp += entry.tp;
    total.fp += entry.fp;
    total.fn += entry.fn;
  }

  return { byType, micro: finalise(total) };
}
