/** At most this many accepted terms go to a notes call as its spelling reference. */
export const SPELLING_TERMS = 40;
/** And at most this many characters of them: the notes calls have a token budget. */
export const SPELLING_CHARS = 600;

// Control characters (newlines, tabs, NUL, DEL, C1) and the Unicode line/paragraph separators.
const CONTROL = /[\x00-\x1f\x7f-\x9f\u2028\u2029]+/g;

/**
 * A term is user-entered text going into a model prompt, so it goes in as data: one line,
 * trimmed, with no newline or control character inside it, so it cannot open a new line of
 * instructions. Empty after cleaning, it is dropped.
 */
function clean(term: string): string {
  return term.replace(CONTROL, ' ').replace(/\s+/g, ' ').trim();
}

/**
 * The spelling reference for the notes calls (spec §3): the team's accepted terms, most
 * used first, so a bullet says "Razorpay" and not "razor pay". Empty with no terms, so
 * the prompt is then exactly what it was.
 */
export function spellingReference(terms: readonly string[]): string {
  const kept: string[] = [];
  let chars = 0;
  for (const raw of terms) {
    const t = clean(raw);
    if (t === '') continue;
    if (kept.length === SPELLING_TERMS || chars + t.length + 2 > SPELLING_CHARS) break;
    kept.push(t);
    chars += t.length + 2;
  }
  return kept.length === 0 ? '' : `Team glossary (spell these exactly as written when they come up): ${kept.join(', ')}\n\n`;
}
