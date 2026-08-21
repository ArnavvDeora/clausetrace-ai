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
