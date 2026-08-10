import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

/** Deepgram rejects excessive boosts; 100 is a safe ceiling. */
const MAX_TERMS = 100;

// Resolved relative to this module so it works from src/ (Vitest), dist/ and Docker.
// Both src/transcribers/ and dist/transcribers/ sit four levels below the repo root.
const here = dirname(fileURLToPath(import.meta.url));
const DEFAULT_PATH = join(here, '..', '..', '..', '..', 'fixtures', 'keyterms.json');

/** Missing or unreadable files yield an empty list — boosts are an optimisation, not a requirement. */
export async function loadKeyterms(path: string = DEFAULT_PATH): Promise<string[]> {
  try {
    const parsed: unknown = JSON.parse(await readFile(path, 'utf8'));
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((t): t is string => typeof t === 'string');
  } catch {
    return [];
  }
}

export function keytermParams(terms: string[]): string[] {
  return terms.slice(0, MAX_TERMS).map((t) => `keyterm=${encodeURIComponent(t)}`);
}
