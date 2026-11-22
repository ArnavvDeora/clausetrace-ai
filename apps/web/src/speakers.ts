/** Text on the page, readable in either theme. */
const PALETTE = [
  'text-sky-700 dark:text-sky-300',
  'text-amber-700 dark:text-amber-300',
  'text-emerald-700 dark:text-emerald-300',
  'text-fuchsia-700 dark:text-fuchsia-300',
  'text-orange-700 dark:text-orange-300',
  'text-cyan-700 dark:text-cyan-300',
];

/** The same people as filled avatars, index for index, so a face and a name agree. */
const AVATARS = [
  'bg-sky-600',
  'bg-amber-600',
  'bg-emerald-600',
  'bg-fuchsia-600',
  'bg-orange-600',
  'bg-cyan-600',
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

/** The avatar fill that matches speakerColour. */
export function speakerAvatar(name: string | null, order: string[]): string {
  if (name === null) return 'bg-fg-ghost';
  const index = order.indexOf(name);
  return AVATARS[(index === -1 ? order.length : index) % AVATARS.length]!;
}

/** One or two letters for an avatar: "Priya" → "P", "Arnav Deora" → "AD". */
export function initials(name: string | null): string {
  if (name === null || name.trim() === '') return '?';
  const words = name.trim().split(/\s+/);
  return (words.length > 1 ? words[0]![0]! + words[1]![0]! : words[0]![0]!).toUpperCase();
}
