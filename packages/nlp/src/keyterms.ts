import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// Resolved relative to this module so it works from src/ (Vitest), dist/ and Docker.
// Both src/ and dist/ sit three levels below the repo root.
const here = dirname(fileURLToPath(import.meta.url));
const DEFAULT_PATH = join(here, '..', '..', '..', 'fixtures', 'keyterms.json');

/**
 * One dictionary, two readers: the worker boosts these terms in Deepgram, and the
 * pipeline repairs against them. A repair that corrected towards a different list
 * than the ASR was boosting would be worse than no repair at all.
 *
 * Missing or unreadable files yield an empty list — the dictionary is an
 * optimisation, not a requirement.
 */
export async function loadKeyterms(path: string = DEFAULT_PATH): Promise<string[]> {
  try {
    const parsed: unknown = JSON.parse(await readFile(path, 'utf8'));
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((t): t is string => typeof t === 'string');
  } catch {
    return [];
  }
}

/**
 * Deepgram's documented limits (developers.deepgram.com/docs/keyterm, checked
 * 2026-12-02): up to 100 keyterms, and at most 500 tokens across all of them per request
 * or stream; over that, the connection is refused ("Keyterm limit exceeded"). We stay
 * well under both. Here, not in the worker, so the api can tell a team which terms fit.
 */
export const MAX_TERMS = 50;
export const MAX_KEYTERM_TOKENS = 300;
const MAX_TERM_CHARS = 40;

/** A pessimistic token count: about three characters per token, at least one per word. */
export function estimateTokens(term: string): number {
  return Math.max(Math.ceil(term.length / 3), term.split(/\s+/).length);
}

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
