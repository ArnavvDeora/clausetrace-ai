import { extractEntities } from '@clausetrace/extract';
import { MAX_CANDIDATES } from '../db/glossary-terms.js';

/** Entity types that are vocabulary (spec §3). Numbers, statuses and paths are not. */
export const SUGGESTED_TYPES: ReadonlySet<string> = new Set(['TECH', 'IDENTIFIER', 'INSTANCE', 'VERSION', 'SERVICE_NAME']);

/**
 * Two to four capitalised words in a row: "Payment Team", "Project Falcon Two".
 * Linear: the repeat is bounded, and each word is followed by a separator its own
 * class cannot match, so nothing can be tried two ways.
 */
const NAME = /\b[A-Z][A-Za-z0-9]*(?:[ -][A-Z][A-Za-z0-9]*){1,3}\b/g;
/** A sentence can start with any of these; they are not part of the name that follows. */
const LEADING = new Set([
  'a', 'an', 'the', 'so', 'and', 'but', 'or', 'then', 'okay', 'ok', 'yes', 'no', 'yeah', 'we', 'i', 'you',
  'this', 'that', 'also', 'hi', 'hey', 'if', 'when', 'our', 'my', 'for', 'in', 'on', 'at', 'to', 'is', 'it', 'let', 'maybe',
]);
const MIN_NAME_REPEATS = 2;

/** "The Project Falcon" → "Project Falcon"; null when one word or none is left. */
function trimName(raw: string): string | null {
  let name = raw;
  for (;;) {
    const first = /^([A-Za-z0-9]+)[ -]/.exec(name);
    if (first === null || !LEADING.has(first[1]!.toLowerCase())) break;
    name = name.slice(first[0].length);
  }
  return /[ -]/.test(name) ? name : null;
}

const isWordChar = (c: string | undefined): boolean => c !== undefined && /[a-z0-9_]/.test(c);

/** How often a lower-cased term stands alone in a lower-cased chunk. */
function countWord(lower: string, term: string): number {
  let n = 0;
  for (let i = lower.indexOf(term); i !== -1; i = lower.indexOf(term, i + term.length)) {
    if (!isWordChar(lower[i - 1]) && !isWordChar(lower[i + term.length])) n++;
  }
  return Math.max(n, 1);
}

/** Sentences and lines. A full stop only ends one before whitespace, so t3.medium and v2.4 stay whole. */
const CHUNK = /[.!?]+(?=\s|$)|\n+/;

const MAX_CHUNK = 500;

/** Sentences and lines, with their offsets; a longer run is wrapped at whitespace so the extractor never sees more than 500 characters. */
function* chunks(text: string): Generator<{ chunk: string; at: number }> {
  let offset = 0;
  for (const piece of text.split(CHUNK)) {
    let at = text.indexOf(piece, offset);
    offset = at + piece.length;
    let rest = piece;
    while (rest.length > MAX_CHUNK) {
      const cut = rest.lastIndexOf(' ', MAX_CHUNK);
      const n = cut > 0 ? cut : MAX_CHUNK;
      yield { chunk: rest.slice(0, n), at };
      rest = rest.slice(n);
      at += n;
    }
    yield { chunk: rest, at };
  }
}

/**
 * Terms worth suggesting from a document or a transcript (spec §3): the vocabulary types
 * the regex extractor finds, as written, plus capitalised multi-word names said or written
 * at least twice. Ranked by how often they occur. No model is called.
 */
export function glossaryCandidates(text: string, max = MAX_CANDIDATES): string[] {
  const found = new Map<string, { term: string; first: number; count: number }>();
  // extractEntities dedupes within one call, so it runs per sentence and each term is counted
  // inside its own (short) chunk, then summed. Linear in the text, not terms x text.
  for (const { chunk, at } of chunks(text)) {
    if (chunk.length < 2) continue;
    const lower = chunk.toLowerCase();
    const seenHere = new Set<string>();
    for (const e of extractEntities(chunk)) {
      if (!SUGGESTED_TYPES.has(e.type) || !/[A-Za-z]/.test(e.rawValue)) continue;
      const term = e.rawValue.trim();
      const key = term.toLowerCase();
      if (seenHere.has(key)) continue;
      seenHere.add(key);
      const n = countWord(lower, key);
      const seen = found.get(key);
      if (seen) seen.count += n;
      else found.set(key, { term, first: at + e.start, count: n });
    }
  }

  const names = new Map<string, { name: string; count: number; first: number }>();
  for (const m of text.matchAll(NAME)) {
    const name = trimName(m[0]);
    if (name === null) continue;
    const key = name.toLowerCase();
    const seen = names.get(key);
    if (seen) seen.count++;
    else names.set(key, { name, count: 1, first: m.index ?? 0 });
  }
  for (const n of names.values()) {
    if (n.count < MIN_NAME_REPEATS) continue;
    const seen = found.get(n.name.toLowerCase());
    if (seen) seen.count = Math.max(seen.count, n.count);
    else found.set(n.name.toLowerCase(), { term: n.name, first: n.first, count: n.count });
  }

  return [...found.values()]
    .sort((a, b) => b.count - a.count || a.first - b.first)
    .slice(0, max)
    .map((f) => f.term);
}
