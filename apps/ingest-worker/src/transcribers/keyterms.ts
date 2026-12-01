import { loadKeyterms } from '@clausetrace/nlp';

/** Deepgram rejects excessive boosts; 100 is a safe ceiling. */
const MAX_TERMS = 100;

// The dictionary itself lives in @clausetrace/nlp, because the api repairs ASR output
// against the same list this boosts. Two lists would mean repairing towards terms the
// ASR was never told to expect.
export { loadKeyterms };

/**
 * The team's glossary first (this meeting's agenda, the team's own terms), then the
 * built-in dictionary, deduped case-insensitively and capped at Deepgram's limit.
 */
export function mergeKeyterms(team: string[], base: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const t of [...team, ...base]) {
    const key = t.trim().toLowerCase();
    if (key === '' || seen.has(key)) continue;
    seen.add(key);
    out.push(t.trim());
    if (out.length === MAX_TERMS) break;
  }
  return out;
}

export function keytermParams(terms: string[]): string[] {
  return terms.slice(0, MAX_TERMS).map((t) => `keyterm=${encodeURIComponent(t)}`);
}
