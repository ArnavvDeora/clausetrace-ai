import { extractEntities } from '@clausetrace/extract';

/**
 * Leading and trailing punctuation only. `db/pool.ts` and `ERR_5011` are single
 * tokens — splitting on every non-letter would turn each technical term into a
 * handful of fragments and make the recall figure meaningless.
 */
const EDGE_PUNCTUATION = /^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu;

export function tokenise(text: string): string[] {
  return text
    .toLowerCase()
    .split(/\s+/)
    .map((token) => token.replace(EDGE_PUNCTUATION, ''))
    .filter((token) => token !== '');
}

/** Levenshtein over tokens: substitutions, deletions and insertions, all weight one. */
function editDistance(a: string[], b: string[]): number {
  let previous = Array.from({ length: b.length + 1 }, (_, i) => i);

  for (let i = 1; i <= a.length; i += 1) {
    const current = [i];
    for (let j = 1; j <= b.length; j += 1) {
      current[j] =
        a[i - 1] === b[j - 1]
          ? previous[j - 1]!
          : 1 + Math.min(previous[j]!, current[j - 1]!, previous[j - 1]!);
    }
    previous = current;
  }

  return previous[b.length]!;
}

/**
 * Errors over reference length (§7.4). Deliberately uncapped: a hallucinating
 * transcriber inserts more words than were spoken and is worse than a silent one,
 * which a metric clamped at 1.0 would rank the same.
 */
export function wordErrorRate(reference: string, hypothesis: string): number {
  const ref = tokenise(reference);
  const hyp = tokenise(hypothesis);

  if (ref.length === 0) return hyp.length === 0 ? 0 : 1;
  return editDistance(ref, hyp) / ref.length;
}

export interface TermRecall {
  recall: number;
  total: number;
  survived: number;
  missed: string[];
}

/**
 * Of the technical tokens actually spoken, how many survived transcription. This is
 * the figure that matters more than WER: a transcript that renders `payment-svc` as
 * "payment service" has lost the token retrieval keys on, and its overall WER barely
 * moves.
 *
 * Terms are found with the same regex extractor the pipeline uses, so "technical
 * token" means the same thing here as it does everywhere else in the system.
 */
export function technicalTermRecall(reference: string, hypothesis: string): TermRecall {
  const terms = [...new Set(extractEntities(reference).map((e) => e.rawValue))];
  if (terms.length === 0) return { recall: 1, total: 0, survived: 0, missed: [] };

  // Searched anywhere in the hypothesis, not at the same position: a transcriber that
  // moved a word still preserved the term, and word order is what WER measures.
  const missed = terms.filter((term) => !hypothesis.includes(term));
  const survived = terms.length - missed.length;

  return { recall: survived / terms.length, total: terms.length, survived, missed };
}

export interface AsrSummary {
  wer: number;
  termRecall: number;
  clips: number;
  missed: string[];
}

export function summariseAsr(clips: Array<{ reference: string; hypothesis: string }>): AsrSummary {
  if (clips.length === 0) return { wer: 0, termRecall: 0, clips: 0, missed: [] };

  let errorSum = 0;
  let terms = 0;
  let survived = 0;
  const missed: string[] = [];

  for (const clip of clips) {
    errorSum += wordErrorRate(clip.reference, clip.hypothesis);
    const recall = technicalTermRecall(clip.reference, clip.hypothesis);
    terms += recall.total;
    survived += recall.survived;
    missed.push(...recall.missed);
  }

  return {
    wer: errorSum / clips.length,
    // Pooled rather than averaged per clip: a clip with one term and a clip with nine
    // should not weigh the same, and the question is how many terms survived overall.
    termRecall: terms === 0 ? 1 : survived / terms,
    clips: clips.length,
    missed: [...new Set(missed)],
  };
}
