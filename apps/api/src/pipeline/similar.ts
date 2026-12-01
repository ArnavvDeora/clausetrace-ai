/**
 * Cheap, deterministic text similarity for deduping bullets and issue titles: no model,
 * no embeddings, so it can run on every notes update and before every filing.
 *
 * Deliberately strict (final review I3): two items that differ in a number or code
 * ("502" vs "504"), or in what is done ("fix" vs "write tests for"), are different work.
 * A missed merge costs a duplicate bullet; a wrong merge loses an item.
 */
const STOP = new Set([
  'a', 'an', 'the', 'and', 'or', 'to', 'of', 'for', 'on', 'in', 'at', 'by', 'with', 'is', 'are', 'be',
  'we', 'will', 'it', 'this', 'that', 'from', 'as', 'into', 'up', 'do', 'does', 'should', 'can',
  'then', 'so', 'our', 'us', 'they', 'their', 'its', 'has', 'have', 'was', 'were', 'not', 'no',
  'need', 'needs', 'must', 'going', 'get', 'also', 'please', 'all', 'some',
  // Deadlines say when, not what: they must not make two items look alike.
  'today', 'tonight', 'tomorrow', 'week', 'next', 'end', 'day', 'eod', 'kal', 'tak',
  'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday',
]);

function stem(w: string): string {
  if (w.length > 5 && w.endsWith('ing')) return w.slice(0, -3);
  if (w.length > 4 && /(?:x|ss|ch|sh)es$/.test(w)) return w.slice(0, -2);
  if (w.length > 3 && w.endsWith('s') && !w.endsWith('ss')) return w.slice(0, -1);
  return w;
}

export function contentTokens(text: string): Set<string> {
  const words = text
    .toLowerCase()
    .replace(/[^a-z0-9.\s_-]/g, ' ')
    .split(/\s+/)
    .map((w) => w.replace(/^[.\-_]+|[.\-_]+$/g, ''))
    .filter((w) => w !== '' && !STOP.has(w))
    .map(stem);
  return new Set(words);
}

/** Tokens that name one specific thing: numbers, codes, versions ("502", "t3.medium", "v2.4"). */
const specific = (tokens: Set<string>): Set<string> => new Set([...tokens].filter((t) => /\d/.test(t)));

/** What is done, when the item starts with it. Synonyms count as the same verb. */
const VERB_GROUPS: string[][] = [
  ['fix', 'repair', 'resolve', 'patch', 'debug', 'investigate', 'look'],
  ['add', 'create', 'build', 'implement', 'set', 'introduce', 'write', 'make'],
  ['test', 'tests', 'verify', 'validate'],
  ['remove', 'delete', 'drop'],
  ['update', 'change', 'bump', 'increase', 'raise', 'upgrade', 'move', 'migrate'],
  ['check', 'review', 'monitor', 'measure'],
  ['ship', 'release', 'deploy'],
  ['document', 'doc', 'docs'],
];
function verbGroup(text: string): number | null {
  const first = text.toLowerCase().match(/[a-z]+/g) ?? [];
  // Skip a leading owner ("Kabir to fix…", "Riya fixes…"): look at the first two words.
  for (const w of first.slice(0, 3)) {
    const s = stem(w);
    const i = VERB_GROUPS.findIndex((g) => g.includes(s) || g.includes(w));
    if (i >= 0) return i;
  }
  return null;
}

/** Jaccard over content words, with containment for a fragment of a longer bullet. */
export function similarity(a: string, b: string): number {
  const x = contentTokens(a);
  const y = contentTokens(b);
  if (x.size === 0 || y.size === 0) return 0;
  // Different numbers or codes on both sides: different items, however alike the rest.
  const sx = specific(x);
  const sy = specific(y);
  if (sx.size > 0 && sy.size > 0 && ![...sx].some((t) => sy.has(t))) return 0;
  if (sx.size > 0 && sy.size > 0 && [...sx].some((t) => !sy.has(t)) && [...sy].some((t) => !sx.has(t))) return 0;
  // A different action on the same object ("fix the bug" vs "write tests for the bug").
  const vx = verbGroup(a);
  const vy = verbGroup(b);
  if (vx !== null && vy !== null && vx !== vy) return 0;
  let shared = 0;
  for (const t of x) if (y.has(t)) shared++;
  const jaccard = shared / (x.size + y.size - shared);
  // A fragment of a longer bullet: at least four shared words, all of the shorter one's.
  const smaller = Math.min(x.size, y.size);
  const containment = shared >= 4 ? shared / smaller : 0;
  return Math.max(jaccard, containment * 0.9);
}

/** Same item, said differently: what the notes dedupe on. */
export const SAME_ITEM = 0.75;
/** Same issue: what lets the ticket agent comment without asking the model. */
export const SAME_TICKET = 0.8;

export function sameItem(a: string, b: string): boolean {
  return similarity(a, b) >= SAME_ITEM;
}
