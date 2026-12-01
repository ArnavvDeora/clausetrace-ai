/**
 * Cheap, deterministic text similarity for deduping bullets and issue titles: no model,
 * no embeddings, so it can run on every notes update and before every filing.
 */
const STOP = new Set([
  'a', 'an', 'the', 'and', 'or', 'to', 'of', 'for', 'on', 'in', 'at', 'by', 'with', 'is', 'are', 'be',
  'we', 'will', 'it', 'this', 'that', 'from', 'as', 'into', 'up', 'do', 'does', 'should', 'can',
  'then', 'so', 'our', 'us', 'they', 'their', 'its', 'has', 'have', 'was', 'were', 'not', 'no',
]);

export function contentTokens(text: string): Set<string> {
  const words = text
    .toLowerCase()
    .replace(/[^a-z0-9.\s_-]/g, ' ')
    .split(/\s+/)
    .map((w) => w.replace(/^[.\-_]+|[.\-_]+$/g, ''))
    .filter((w) => w !== '' && !STOP.has(w))
    // A light stem, so "tokens" meets "token".
    .map((w) => (w.length > 3 && w.endsWith('s') && !w.endsWith('ss') ? w.slice(0, -1) : w));
  return new Set(words);
}

/** Jaccard over content words, with containment for a fragment of a longer bullet. */
export function similarity(a: string, b: string): number {
  const x = contentTokens(a);
  const y = contentTokens(b);
  if (x.size === 0 || y.size === 0) return 0;
  let shared = 0;
  for (const t of x) if (y.has(t)) shared++;
  const jaccard = shared / (x.size + y.size - shared);
  const smaller = Math.min(x.size, y.size);
  const containment = smaller >= 3 ? shared / smaller : 0;
  return Math.max(jaccard, containment * 0.9);
}

/** Same item, said differently: what the notes and the ticket agent dedupe on. */
export const SAME_ITEM = 0.5;

export function sameItem(a: string, b: string): boolean {
  return similarity(a, b) >= SAME_ITEM;
}
