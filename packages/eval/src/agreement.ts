import type { BenchmarkSegment } from './dataset.js';

const NONE = 'NONE';

/**
 * Every span either annotator marked becomes one comparison, labelled with its type
 * or NONE for the annotator who did not mark it. Agreement over marked spans alone
 * would score only the cases they already agreed existed.
 */
export function labelPairs(a: BenchmarkSegment, b: BenchmarkSegment): Array<[string, string]> {
  const key = (s: { start: number; end: number }): string => `${s.start}:${s.end}`;
  const left = new Map(a.entities.map((e) => [key(e), e.type as string]));
  const right = new Map(b.entities.map((e) => [key(e), e.type as string]));

  const spans = [...new Set([...left.keys(), ...right.keys()])].sort();
  return spans.map((span) => [left.get(span) ?? NONE, right.get(span) ?? NONE]);
}

/**
 * Cohen's κ: agreement above what chance would produce, given each annotator's own
 * label distribution. Raw agreement flatters annotators who both mostly say NONE.
 */
export function cohensKappa(pairs: Array<[string, string]>): number {
  if (pairs.length === 0) return 0;

  const total = pairs.length;
  const agreed = pairs.filter(([a, b]) => a === b).length;
  const observed = agreed / total;

  const leftCounts = new Map<string, number>();
  const rightCounts = new Map<string, number>();
  for (const [a, b] of pairs) {
    leftCounts.set(a, (leftCounts.get(a) ?? 0) + 1);
    rightCounts.set(b, (rightCounts.get(b) ?? 0) + 1);
  }

  let expected = 0;
  for (const [label, count] of leftCounts) {
    expected += (count / total) * ((rightCounts.get(label) ?? 0) / total);
  }

  // Both annotators used one label throughout: they never disagreed, and reporting
  // perfect agreement is the honest reading of an otherwise undefined formula.
  if (expected === 1) return observed === 1 ? 1 : 0;

  return (observed - expected) / (1 - expected);
}

export function agreementOverOverlap(segments: BenchmarkSegment[]): {
  kappa: number;
  overlapping: number;
  annotators: string[];
} {
  const byId = new Map<string, BenchmarkSegment[]>();
  for (const segment of segments) {
    byId.set(segment.id, [...(byId.get(segment.id) ?? []), segment]);
  }

  const pairs: Array<[string, string]> = [];
  const annotators = new Set<string>();
  let overlapping = 0;

  for (const group of byId.values()) {
    const [first, second] = group;
    if (first === undefined || second === undefined) continue;
    overlapping += 1;
    annotators.add(first.annotator);
    annotators.add(second.annotator);
    pairs.push(...labelPairs(first, second));
  }

  return {
    kappa: overlapping === 0 ? 0 : cohensKappa(pairs),
    overlapping,
    annotators: [...annotators],
  };
}
