import { createRequire } from 'node:module';

/**
 * Part-of-speech tags for what the meeting named, in Penn Treebank tags (NNP, NN,
 * CD, VB…). Tagged in the context of the sentence it was said in, because the same
 * word is a noun in one line and a verb in the next.
 *
 * The tagger is wink-pos-tagger: a rule-and-lexicon tagger that runs locally, with
 * no model call. It splits identifiers into pieces ("ERR_5011" is ERR, _, 5011), so
 * each mention is given one tag for the whole span: a proper noun if any piece is
 * one — an error code or a service is a name — and otherwise the tag of its head,
 * the last piece that is not punctuation.
 */

interface TaggedToken {
  value: string;
  pos: string;
  tag: 'word' | 'number' | 'punctuation' | string;
}
interface WinkTagger {
  tagSentence(sentence: string): TaggedToken[];
}

const require = createRequire(import.meta.url);
let tagger: WinkTagger | null = null;
/** Built once, on first use: the lexicon takes a moment to load. */
function getTagger(): WinkTagger {
  tagger ??= (require('wink-pos-tagger') as () => WinkTagger)();
  return tagger;
}

/**
 * Builds the tagger now rather than on the first entity: loading its lexicon takes
 * most of a second, which would otherwise land on the first meeting after a restart.
 */
export function warmTagger(): void {
  getTagger();
}

/** Tags that carry no part of speech of their own. */
const PUNCTUATION = new Set(['HYPH', '.', ',', ':', '``', "''", '-LRB-', '-RRB-', 'NFP', 'SYM', '$', '#']);
const PROPER = new Set(['NNP', 'NNPS']);

export interface TokenSpan {
  text: string;
  pos: string;
  start: number;
  end: number;
}

/**
 * Every token with its place in the original text. The tagger reports tokens
 * without offsets, so they are found again in order; a token that cannot be found
 * (the tagger normalised it) is dropped rather than placed somewhere wrong.
 */
export function tagText(text: string): TokenSpan[] {
  if (text.trim() === '') return [];
  const spans: TokenSpan[] = [];
  let cursor = 0;
  for (const token of getTagger().tagSentence(text)) {
    const at = text.indexOf(token.value, cursor);
    if (at === -1) continue;
    spans.push({ text: token.value, pos: token.pos, start: at, end: at + token.value.length });
    cursor = at + token.value.length;
  }
  return spans;
}

/** One tag for the characters [start, end) of a tagged text; null if no token falls there. */
export function posOfSpan(tokens: TokenSpan[], start: number, end: number): string | null {
  const inside = tokens.filter((t) => t.start < end && t.end > start);
  const words = inside.filter((t) => !PUNCTUATION.has(t.pos));
  if (words.length === 0) return null;
  if (words.some((t) => PROPER.has(t.pos))) return 'NNP';
  return words[words.length - 1]!.pos;
}

/**
 * Adds a `pos` to each mention, from the line it was said on. `textOf` answers a
 * segment id with that line's text; a mention whose line is unknown keeps no tag.
 * Each line is tagged once however many mentions it carries.
 */
export function tagMentions<M extends { segmentId: string; charStart: number; charEnd: number }>(
  mentions: M[],
  textOf: (segmentId: string) => string | undefined,
): Array<M & { pos?: string }> {
  const cache = new Map<string, TokenSpan[]>();
  return mentions.map((m) => {
    const text = textOf(m.segmentId);
    if (text === undefined) return m;
    let tokens = cache.get(m.segmentId);
    if (tokens === undefined) {
      tokens = tagText(text);
      cache.set(m.segmentId, tokens);
    }
    const pos = posOfSpan(tokens, m.charStart, m.charEnd);
    return pos === null ? m : { ...m, pos };
  });
}
