import { contentTokens, sameItem, similarity } from './similar.js';

/**
 * A bullet's stable key: its content words, sorted. Set once when its task is made and
 * never recomputed, so a later rewording keeps the task (the matcher finds it), and a
 * redelivered close of the same notes finds the same key.
 */
export function notesKey(text: string): string {
  const words = [...contentTokens(text)].sort();
  return words.length > 0 ? words.join(' ') : text.trim().toLowerCase();
}

export interface TaskCandidate {
  id: string;
  /** The task's latest bullet wording (notes_text), or its title. */
  text: string;
  segmentIds: string[];
  /** Has a GitHub issue: the voice-ticket twin rule (I4) needs only a shared line. */
  filed: boolean;
}

/** A shared cited line is enough only when the two also look like the same work. */
export const SEGMENT_MATCH = 0.3;

/**
 * Which existing task each bullet of a notes version is. Three passes over every
 * bullet, strongest first, so an exact match anywhere beats a looser one; each task
 * is claimed at most once. A bullet with no entry is new work.
 */
export function pairBullets(
  tasks: TaskCandidate[],
  bullets: Array<{ text: string; segmentIds: string[] }>,
): Map<number, string> {
  const out = new Map<number, string>();
  const claimed = new Set<string>();
  const pass = (fits: (task: TaskCandidate, bullet: { text: string; segmentIds: string[] }) => boolean): void => {
    bullets.forEach((b, i) => {
      if (out.has(i)) return;
      const task = tasks.find((c) => !claimed.has(c.id) && fits(c, b));
      if (task !== undefined) {
        out.set(i, task.id);
        claimed.add(task.id);
      }
    });
  };
  pass((c, b) => c.text === b.text);
  pass((c, b) => sameItem(c.text, b.text));
  pass(
    (c, b) =>
      c.segmentIds.some((id) => b.segmentIds.includes(id)) && (c.filed || similarity(c.text, b.text) >= SEGMENT_MATCH),
  );
  return out;
}
