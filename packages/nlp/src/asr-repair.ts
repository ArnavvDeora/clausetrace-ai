/** Levenshtein, iterative and allocation-light: this runs on every finalised segment. */
function distance(a: string, b: string): number {
  if (a === b) return 0;
  let previous = Array.from({ length: b.length + 1 }, (_, i) => i);

  for (let i = 1; i <= a.length; i++) {
    const current = [i];
    for (let j = 1; j <= b.length; j++) {
      const substitution = (previous[j - 1] ?? 0) + (a[i - 1] === b[j - 1] ? 0 : 1);
      const insertion = (current[j - 1] ?? 0) + 1;
      const deletion = (previous[j] ?? 0) + 1;
      current[j] = Math.min(substitution, insertion, deletion);
    }
    previous = current;
  }

  return previous[b.length] ?? 0;
}

/**
 * A term is only worth correcting to if it is long enough that a near-miss is
 * unlikely to be an ordinary word. Below this, "down" would become "own".
 */
const MIN_TERM_LENGTH = 6;

function tolerance(term: string): number {
  return term.length >= 10 ? 2 : 1;
}

/**
 * Corrects tokens against the keyterm dictionary. Deliberately conservative: a wrong
 * correction is worse than a missed one, because it invents an entity that was never
 * said and the extractor downstream cannot tell the difference.
 */
export function repair(text: string, dictionary: string[]): string {
  const terms = dictionary.filter((t) => t.length >= MIN_TERM_LENGTH);
  if (terms.length === 0) return text;

  // Hyphenated terms first: "payment svc" is only repairable if the pair is considered
  // before the tokeniser splits it into two short words.
  let repaired = text;
  for (const term of terms) {
    if (!term.includes('-')) continue;
    const spaced = term.replace(/-/g, '[ -]');
    repaired = repaired.replace(new RegExp(`\\b${spaced}\\b`, 'gi'), term);
  }

  return repaired.replace(/[A-Za-z][A-Za-z0-9_]*/g, (token) => {
    if (token.length < MIN_TERM_LENGTH) return token;

    let best: { term: string; d: number } | null = null;
    for (const term of terms) {
      const d = distance(token.toLowerCase(), term.toLowerCase());
      if (d === 0) return term;
      if (d <= tolerance(term) && (best === null || d < best.d)) best = { term, d };
    }
    return best === null ? token : best.term;
  });
}
