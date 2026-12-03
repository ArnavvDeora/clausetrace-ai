import { capKeyterms } from '@clausetrace/nlp';

// The dictionary and the cap live in @clausetrace/nlp: the api repairs against the same
// list this boosts, and tells a team which glossary terms fit under the same cap.
export { loadKeyterms, capKeyterms, estimateTokens, MAX_TERMS, MAX_KEYTERM_TOKENS } from '@clausetrace/nlp';

/** The team's glossary first (this meeting's agenda, the team's own terms), then the built-in dictionary. */
export function mergeKeyterms(team: string[], base: string[]): string[] {
  return capKeyterms([...team, ...base]);
}

export function keytermParams(terms: string[]): string[] {
  return capKeyterms(terms).map((t) => `keyterm=${encodeURIComponent(t)}`);
}
