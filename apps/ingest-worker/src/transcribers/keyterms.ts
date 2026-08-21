import { loadKeyterms } from '@clausetrace/nlp';

/** Deepgram rejects excessive boosts; 100 is a safe ceiling. */
const MAX_TERMS = 100;

// The dictionary itself lives in @clausetrace/nlp, because the api repairs ASR output
// against the same list this boosts. Two lists would mean repairing towards terms the
// ASR was never told to expect.
export { loadKeyterms };

export function keytermParams(terms: string[]): string[] {
  return terms.slice(0, MAX_TERMS).map((t) => `keyterm=${encodeURIComponent(t)}`);
}
