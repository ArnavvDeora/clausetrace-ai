/** Levenshtein, iterative and allocation-light: this runs on every finalised segment. */
function distance(a: string, b: string): number {
  if (a === b) return 0;
  let previous = Array.from({ length: b.length + 1 }, (_, i) => i);

  for (let i = 1; i <= a.length; i++) {
    const current = [i];
    for (let j = 1; j <= b.length; j++) {
      const substitution = (previous[j - 1] ?? 0) + (a[i - 1] === b[j - 1] ? 0 : 1);
      const insertion = (current[j - 1] ?? 0) + 1;
      const deletion = (previous[j] ?? 0) + 1;
      current[j] = Math.min(substitution, insertion, deletion);
    }
    previous = current;
  }

  return previous[b.length] ?? 0;
}

/**
 * A term is only worth correcting to if it is long enough that a near-miss is
 * unlikely to be an ordinary word. Below this, "down" would become "own".
 */
const MIN_TERM_LENGTH = 6;

function tolerance(term: string): number {
  return term.length >= 10 ? 2 : 1;
}

/**
 * Corrects tokens against the keyterm dictionary. Deliberately conservative: a wrong
 * correction is worse than a missed one, because it invents an entity that was never
 * said and the extractor downstream cannot tell the difference.
 */
export function repair(text: string, dictionary: string[], teamAliases: readonly AliasRule[] = []): string {
  const aliased = applyAliases(repairAliases(text), teamAliases);
  const terms = dictionary.filter((t) => t.length >= MIN_TERM_LENGTH);
  if (terms.length === 0) return aliased;

  // Hyphenated terms first: "payment svc" is only repairable if the pair is considered
  // before the tokeniser splits it into two short words.
  let repaired = aliased;
  for (const term of terms) {
    if (!term.includes('-')) continue;
    // The term is text: every character literal, only its hyphens also match a space, and
    // it goes in through a function so `$&` is never expanded.
    const spaced = escapeRegExp(term).replace(/-/g, '[ -]');
    const pattern = new RegExp(`(?<![A-Za-z0-9_])${spaced}(?![A-Za-z0-9_])`, 'gi');
    repaired = repaired.replace(pattern, () => term);
  }

  return repaired.replace(/[A-Za-z][A-Za-z0-9_]*/g, (token) => {
    if (token.length < MIN_TERM_LENGTH) return token;

    let best: { term: string; d: number } | null = null;
    for (const term of terms) {
      const d = distance(token.toLowerCase(), term.toLowerCase());
      if (d === 0) return term;
      if (d <= tolerance(term) && (best === null || d < best.d)) best = { term, d };
    }
    return best === null ? token : best.term;
  });
}

/**
 * How Deepgram actually misheard technical terms in a real call (Call 1, CT-04): spelled
 * out letter by letter, split in two, or turned into a common word. Each pattern is a
 * phrase no ordinary sentence contains, so the substitution cannot invent a term.
 */
const ALIASES: AliasRule[] = [
  [/\b(?:tv|tee[ -]?three|t[ -]?three|t[ -]3)[ .-]?medium\b/gi, 't3.medium'],
  [/\b(?:t[ .-]t[ .-]l|tee[ -]tee[ -]el)\b/gi, 'TTL'],
  [/\bengine[ -]?x\b/gi, 'Nginx'],
  [/\b(?:jay[ -]double[ -]?you[ -]tee|j[ .-]w[ .-]t)\b/gi, 'JWT'],
  [/\brazor[ -]pay\b/gi, 'Razorpay'],
  [/\b(?:post[ -]gress?|postgre)\b(?!s)/gi, 'Postgres'],
  [/\bmongo[ -]db\b/gi, 'MongoDB'],
  [/\bp[ -]?ninety[ -]five\b/gi, 'p95'],
  // "a sixty second detail": a duration followed by "detail" is a TTL, never a detail.
  [
    /\b((?:\d+|one|five|ten|fifteen|thirty|sixty|ninety)[ -](?:seconds?|minutes?|hours?)[ -])detail\b/gi,
    '$1TTL',
  ],
];

/** "cash" is "cache" only near words that only a cache sentence has. */
const INFRA_WORDS = /^(?:redis|layer|ttl|invalidate|invalidated|invalidation|memcached|evict|eviction)$/i;
const CASH_WINDOW = 6;

function cashToCache(text: string): string {
  const words = [...text.matchAll(/[A-Za-z][A-Za-z0-9_.]*/g)].map((m) => ({
    word: m[0],
    index: m.index ?? 0,
  }));
  let out = text;
  // Right to left, so earlier indices stay valid as replacements change lengths.
  for (let i = words.length - 1; i >= 0; i--) {
    const w = words[i]!;
    if (w.word.toLowerCase() !== 'cash') continue;
    const near = words
      .slice(Math.max(0, i - CASH_WINDOW), i + CASH_WINDOW + 1)
      .some((n) => INFRA_WORDS.test(n.word.replace(/\.$/, '')));
    if (!near) continue;
    const replacement = w.word[0] === 'C' ? 'Cache' : 'cache';
    out = out.slice(0, w.index) + replacement + out.slice(w.index + w.word.length);
  }
  return out;
}

/** Fixed corrections for known mishearings; runs before the dictionary repair. */
export function repairAliases(text: string): string {
  let out = text;
  for (const [pattern, term] of ALIASES) out = out.replace(pattern, term);
  return cashToCache(out);
}

/** A fixed correction: every match of the pattern becomes the term. */
export type AliasRule = readonly [RegExp, string];

const escapeRegExp = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** Shorter than this, a spelling is part of too many ordinary sentences. */
const MIN_SPELLING = 3;
/** A longer spelling is a sentence, not a mishearing. */
const MAX_SPELLING = 60;

/**
 * A team's own mishearings ("razor pay" for Razorpay) as rules of the same shape as
 * ALIASES. A spelling is text, never a pattern: it is escaped, matched as whole words in
 * any case, with spaces standing for a space or a hyphen. Longest first, so "falcon vee
 * two" wins over "falcon".
 */
export function compileSoundsLike(
  entries: ReadonlyArray<{ term: string; soundsLike: readonly string[] }>,
): AliasRule[] {
  const pairs: Array<{ spelling: string; term: string }> = [];
  const seen = new Set<string>();
  for (const { term, soundsLike } of entries) {
    for (const raw of soundsLike) {
      // Split on every separator the rule will match, so no piece is a bare '-' that
      // overlaps the joiner (that backtracks catastrophically on a hyphen run).
      const spelling = raw.split(/[\s-]+/).filter(Boolean).join(' ');
      const key = spelling.toLowerCase();
      if (spelling.length < MIN_SPELLING || spelling.length > MAX_SPELLING || !/[a-z]/i.test(spelling) || spelling === term || seen.has(key)) continue;
      seen.add(key);
      pairs.push({ spelling, term });
    }
  }
  pairs.sort((a, b) => b.spelling.length - a.spelling.length);
  return pairs.map(({ spelling, term }) => {
    const body = spelling.split(' ').map(escapeRegExp).join('[\\s-]+');
    return [new RegExp(`(?<![A-Za-z0-9_])${body}(?![A-Za-z0-9_])`, 'gi'), term] as const;
  });
}

const matchers = new WeakMap<readonly AliasRule[], RegExp>();

/** The one alternation for a rule set, built once per set (a team's cache entry), not per line. */
export function combinedMatcher(rules: readonly AliasRule[]): RegExp {
  let combined = matchers.get(rules);
  if (combined === undefined) {
    combined = new RegExp(rules.map(([p]) => `(${p.source})`).join('|'), 'gi');
    matchers.set(rules, combined);
  }
  return combined;
}

/**
 * Applies compiled sounds-like rules in ONE pass over the text: the patterns are joined
 * into a single alternation (longest first, as compiled), so a term just written ("Falcon
 * v2") is never matched again by a shorter spelling ("falcon"). The term is inserted as
 * written: no `$1` expansion. Only for compileSoundsLike's rules, whose patterns have no
 * capturing groups, so group i is rule i.
 */
export function applyAliases(text: string, rules: readonly AliasRule[]): string {
  if (rules.length === 0) return text;
  const combined = combinedMatcher(rules);
  return text.replace(combined, (...args: unknown[]) => {
    const groups = args.slice(1, rules.length + 1);
    return rules[groups.findIndex((g) => g !== undefined)]![1];
  });
}
