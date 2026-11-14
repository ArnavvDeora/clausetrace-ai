/**
 * Metrics for v2's meeting intelligence: what the type classifier, the notes, the
 * contradiction checker and the ticket agent are scored with. Pure functions, so a
 * number in the report can be traced to arithmetic that has its own tests.
 */

export interface ClassScore {
  precision: number;
  recall: number;
  f1: number;
  support: number;
}

export interface ClassificationReport {
  accuracy: number;
  macroF1: number;
  perClass: Record<string, ClassScore>;
  /** gold label → predicted label → count */
  confusion: Record<string, Record<string, number>>;
  n: number;
}

const f1 = (p: number, r: number): number => (p + r === 0 ? 0 : (2 * p * r) / (p + r));

export function classification(labels: string[], gold: string[], predicted: string[]): ClassificationReport {
  if (gold.length !== predicted.length) throw new Error('gold and predicted differ in length');
  const confusion: Record<string, Record<string, number>> = {};
  for (const g of labels) confusion[g] = Object.fromEntries(labels.map((p) => [p, 0]));
  gold.forEach((g, i) => {
    const p = predicted[i]!;
    confusion[g] ??= {};
    confusion[g]![p] = (confusion[g]![p] ?? 0) + 1;
  });

  const perClass: Record<string, ClassScore> = {};
  for (const c of labels) {
    const tp = confusion[c]?.[c] ?? 0;
    const predictedC = predicted.filter((p) => p === c).length;
    const support = gold.filter((g) => g === c).length;
    const precision = predictedC === 0 ? 0 : tp / predictedC;
    const recall = support === 0 ? 0 : tp / support;
    perClass[c] = { precision, recall, f1: f1(precision, recall), support };
  }
  const correct = gold.filter((g, i) => g === predicted[i]).length;
  return {
    accuracy: gold.length === 0 ? 0 : correct / gold.length,
    macroF1: labels.reduce((s, c) => s + perClass[c]!.f1, 0) / labels.length,
    perClass,
    confusion,
    n: gold.length,
  };
}

export interface MatchReport {
  truePositives: number;
  precision: number;
  recall: number;
  f1: number;
  pairs: Array<{ gold: string; predicted: string; similarity: number }>;
  missed: string[];
  extra: string[];
}

/**
 * One-to-one, best pairs first: a prediction matches at most one gold item, so saying
 * the same thing twice cannot score twice. The similarity is passed in (MiniLM cosine
 * in the runner), so this stays deterministic under test.
 */
export function matchItems(
  gold: string[],
  predicted: string[],
  similarity: (a: string, b: string) => number,
  threshold = 0.6,
): MatchReport {
  const candidates: Array<{ g: number; p: number; s: number }> = [];
  gold.forEach((g, gi) => predicted.forEach((p, pi) => candidates.push({ g: gi, p: pi, s: similarity(g, p) })));
  candidates.sort((a, b) => b.s - a.s);

  const usedG = new Set<number>();
  const usedP = new Set<number>();
  const pairs: MatchReport['pairs'] = [];
  for (const c of candidates) {
    if (c.s < threshold) break;
    if (usedG.has(c.g) || usedP.has(c.p)) continue;
    usedG.add(c.g);
    usedP.add(c.p);
    pairs.push({ gold: gold[c.g]!, predicted: predicted[c.p]!, similarity: c.s });
  }
  pairs.sort((a, b) => gold.indexOf(a.gold) - gold.indexOf(b.gold));

  const tp = pairs.length;
  // Nothing expected and nothing said is a correct answer, not an undefined one.
  const precision = predicted.length === 0 ? (gold.length === 0 ? 1 : 0) : tp / predicted.length;
  const recall = gold.length === 0 ? (predicted.length === 0 ? 1 : 0) : tp / gold.length;
  return {
    truePositives: tp,
    precision,
    recall,
    f1: f1(precision, recall),
    pairs,
    missed: gold.filter((_, i) => !usedG.has(i)),
    extra: predicted.filter((_, i) => !usedP.has(i)),
  };
}

const CUES: Record<string, RegExp> = {
  incident: /\b(outage|incident|error|errors|500|down|latency|rollback|roll back|alert|paged|sev|failing|broken|spike)\b/g,
  standup: /\b(yesterday|today|blocker|blockers|blocked|standup|stand-up|working on)\b/g,
  planning: /\b(sprint|scope|deadline|estimate|roadmap|priorit\w*|milestone|owns?|by friday|next week|plan)\b/g,
  brainstorm: /\b(idea|ideas|what if|brainstorm|crazy|wild|imagine|could we|maybe we)\b/g,
};

/** The baseline the classifier has to beat: count each type's cue words, most wins. */
export function keywordTypeBaseline(text: string): string {
  const lower = text.toLowerCase();
  let best = 'brainstorm';
  let bestCount = 0;
  for (const [type, re] of Object.entries(CUES)) {
    const count = lower.match(re)?.length ?? 0;
    if (count > bestCount) {
      best = type;
      bestCount = count;
    }
  }
  return best;
}

const numbers = (s: string): string[] => s.match(/\d+(\.\d+)?/g) ?? [];

/**
 * The contradiction baseline, with no model: decisions that read alike either revise a
 * number (an update) or pick a different option (a contradiction); the rest are
 * consistent. `similarity` is the two decisions' embedding cosine.
 */
export function similarityRelationBaseline(
  similarity: number,
  earlier: string,
  decision: string,
  threshold = 0.6,
): 'contradicts' | 'updates' | 'consistent' {
  if (similarity < threshold) return 'consistent';
  const a = numbers(earlier).join(',');
  const b = numbers(decision).join(',');
  return a !== '' && b !== '' && a !== b ? 'updates' : 'contradicts';
}

/** Nearest-rank percentile. */
export function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((x, y) => x - y);
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))]!;
}
