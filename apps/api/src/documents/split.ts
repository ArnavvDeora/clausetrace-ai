/** What a parser hands over: headings and paragraphs, in reading order, with their page if it has pages. */
export interface Block {
  kind: 'heading' | 'paragraph';
  text: string;
  page?: number;
}

/** One retrievable piece of a document, and where in it a reader would find it. */
export interface Passage {
  text: string;
  locator: string;
}

/**
 * Big enough that a passage carries a whole rule with its context, small enough that
 * the embedding is about one thing. A passage that blends two sections retrieves for neither.
 */
export const MIN_WORDS = 150;
export const MAX_WORDS = 250;

export const wordCount = (text: string): number => text.split(/\s+/).filter(Boolean).length;

export function locatorOf(page: number | undefined, heading: string | null): string {
  const parts: string[] = [];
  if (page !== undefined) parts.push(`p. ${page}`);
  if (heading) parts.push(heading);
  return parts.join(' · ');
}

/**
 * Breaks only at whitespace after end punctuation, so the text is never rewritten:
 * "99.9%", "v2.1" and a leading "..." come through as written.
 */
function sentences(text: string): string[] {
  return text.split(/(?<=[.!?]["')\]]*)\s+/).map((s) => s.trim()).filter(Boolean);
}

function byWords(text: string): string[] {
  const w = text.split(/\s+/).filter(Boolean);
  const out: string[] = [];
  for (let i = 0; i < w.length; i += MAX_WORDS) out.push(w.slice(i, i + MAX_WORDS).join(' '));
  return out;
}

/** A paragraph over the limit breaks at sentence ends; a sentence over it, at word boundaries. */
function pieces(paragraph: string): string[] {
  if (wordCount(paragraph) <= MAX_WORDS) return [paragraph];
  const out: string[] = [];
  let current: string[] = [];
  let count = 0;
  for (const sentence of sentences(paragraph)) {
    for (const part of wordCount(sentence) > MAX_WORDS ? byWords(sentence) : [sentence]) {
      const n = wordCount(part);
      if (count > 0 && count + n > MAX_WORDS) {
        out.push(current.join(' '));
        current = [];
        count = 0;
      }
      current.push(part);
      count += n;
    }
  }
  if (current.length > 0) out.push(current.join(' '));
  return out;
}

export function splitPassages(blocks: Block[]): Passage[] {
  const out: Passage[] = [];
  let heading: string | null = null;
  let page: number | undefined;
  let current: string[] = [];
  let count = 0;

  const flush = (): void => {
    if (current.length > 0) out.push({ text: current.join('\n\n'), locator: locatorOf(page, heading) });
    current = [];
    count = 0;
  };

  for (const block of blocks) {
    if (block.page !== page) {
      flush();
      page = block.page;
    }
    if (block.kind === 'heading') {
      flush();
      heading = block.text.trim().slice(0, 80) || null;
      continue;
    }
    for (const piece of pieces(block.text.trim())) {
      if (piece === '') continue;
      const n = wordCount(piece);
      if (count >= MIN_WORDS || (count > 0 && count + n > MAX_WORDS)) flush();
      current.push(piece);
      count += n;
    }
  }
  flush();
  return out;
}
