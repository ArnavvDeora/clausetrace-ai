import { loadKeyterms } from '@clausetrace/nlp';

/**
 * Deepgram's documented limits (developers.deepgram.com/docs/keyterm, checked
 * 2026-12-02): up to 100 keyterms, and at most 500 tokens across all of them per request
 * or stream; over that, the connection is refused ("Keyterm limit exceeded"). We stay
 * well under both: a refused handshake is a meeting with no transcript.
 */
export const MAX_TERMS = 50;
export const MAX_KEYTERM_TOKENS = 300;
/** A keyterm is a term, not a sentence. */
const MAX_TERM_CHARS = 40;

/** A pessimistic token count: about three characters per token, at least one per word. */
export function estimateTokens(term: string): number {
  return Math.max(Math.ceil(term.length / 3), term.split(/\s+/).length);
}

// The dictionary itself lives in @clausetrace/nlp, because the api repairs ASR output
// against the same list this boosts. Two lists would mean repairing towards terms the
// ASR was never told to expect.
export { loadKeyterms };

/** Deduped, short terms only, cut at both the count and the token budget. */
export function capKeyterms(terms: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  let tokens = 0;
  for (const raw of terms) {
    const t = raw.trim();
    const key = t.toLowerCase();
    if (key === '' || t.length > MAX_TERM_CHARS || seen.has(key)) continue;
    const cost = estimateTokens(t);
    if (tokens + cost > MAX_KEYTERM_TOKENS) continue;
    seen.add(key);
    out.push(t);
    tokens += cost;
    if (out.length === MAX_TERMS) break;
  }
  return out;
}

/** The team's glossary first (this meeting's agenda, the team's own terms), then the built-in dictionary. */
export function mergeKeyterms(team: string[], base: string[]): string[] {
  return capKeyterms([...team, ...base]);
}

export function keytermParams(terms: string[]): string[] {
  return capKeyterms(terms).map((t) => `keyterm=${encodeURIComponent(t)}`);
}
