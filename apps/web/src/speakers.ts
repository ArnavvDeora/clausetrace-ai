const PALETTE = [
  'text-sky-300',
  'text-amber-300',
  'text-emerald-300',
  'text-fuchsia-300',
  'text-orange-300',
  'text-cyan-300',
];

/** Speakers in the order they first spoke, which is the order colours are handed out. */
export function speakerOrder(segments: Array<{ speaker: string | null }>): string[] {
  const seen: string[] = [];
  for (const s of segments) {
    if (s.speaker !== null && !seen.includes(s.speaker)) seen.push(s.speaker);
  }
  return seen;
}

/**
 * By order of first appearance rather than by hashing the name: a hash puts six names
 * into six colours with collisions almost every time, and two people sharing a colour
 * is the one thing this exists to prevent. Someone who joins later never changes the
 * colour of anyone already speaking.
 */
export function speakerColour(name: string | null, order: string[]): string {
  if (name === null) return 'text-fg-ghost';
  const index = order.indexOf(name);
  return PALETTE[(index === -1 ? order.length : index) % PALETTE.length]!;
}
