import type { MeetingNotes, NoteBullet } from '@clausetrace/shared';
import { resolveDue } from './due.js';
import { sameItem } from './similar.js';

/**
 * The rules the notes engine enforces in code, whatever the model returns (Call 1:
 * CT-02, 05, 06, 07). Pure, so the eval script and the tests run them without a model.
 */

/** Sections whose bullets survive an update unless the model removes them with a reason. */
// Open questions too: a question the model forgot is as lost as a decision (Call 1 replay).
export const DURABLE_SECTIONS = ['decisions', 'action_items', 'open_questions'] as const;

export interface Removal {
  text: string;
  reason: string;
}

export interface MergeResult {
  notes: MeetingNotes;
  /** Bullets the model dropped silently and the code put back. */
  restored: number;
  /** Bullets the model removed with a reason. */
  removed: number;
}

/**
 * Additive by default: a decision or action item in the current notes survives an update
 * unless the model lists it in `removed` with a reason. One the model reworded or merged
 * survives as its new wording: a new bullet that shares a cited line or most of its words.
 */
export function mergeAdditive(prev: MeetingNotes, next: MeetingNotes, removals: Removal[]): MergeResult {
  const out: MeetingNotes = { ...next };
  let restored = 0;
  let removed = 0;
  for (const key of DURABLE_SECTIONS) {
    const before = prev[key] ?? [];
    if (before.length === 0 || !(key in next)) continue;
    const after = [...(next[key] ?? [])];
    for (const old of before) {
      const kept = after.some(
        (b) => b.segmentIds.some((id) => old.segmentIds.includes(id)) || sameItem(b.text, old.text),
      );
      if (kept) continue;
      // A question a new decision now covers was answered, not forgotten.
      const answered =
        key === 'open_questions' &&
        (next.decisions ?? []).some(
          (d) => d.segmentIds.some((id) => old.segmentIds.includes(id)) || sameItem(d.text, old.text),
        );
      if (answered) continue;
      const reason = removals.find((r) => r.reason.trim() !== '' && sameItem(r.text, old.text));
      if (reason !== undefined) {
        removed++;
        continue;
      }
      after.push(old);
      restored++;
    }
    out[key] = after;
  }
  return { notes: out, restored, removed };
}

/** "Open an issue for the 502", "make a ticket for that": a command, not an action item. */
const COMMAND =
  /^(?:(?:[A-Z][\w-]*|someone|we)\s+(?:to|will|should|must|can)\s+)?(?:please\s+)?(?:open|create|file|raise|make|log)\s+(?:an?\s+|the\s+|a\s+new\s+)?(github\s+)?(issue|ticket|bug(?:\s+report)?)s?\b\s*(for|about|on|to track|tracking|in github|on github)?\s*/i;

/**
 * A request to file in the tracker: "make a ticket for that", "open an issue for the
 * 502", "open a GitHub issue". Not ordinary work that happens to say "issue" or "bug":
 * "raise the issue with the vendor", "log a bug with Deepgram support", "add a bug
 * report template" (final review M2).
 */
export function isTicketCommand(text: string): boolean {
  const t = text.trim();
  const m = COMMAND.exec(t);
  if (!m) return false;
  const [, github, noun, connective] = m;
  const rest = t.slice(m[0].length).trim();
  if (connective !== undefined || github !== undefined) return true;
  // "Make a ticket." — a ticket is always the tracker; an issue or bug needs a "for".
  return /^ticket/i.test(noun!) && !/^with\b/i.test(rest);
}

/** What the command asks to file: "Open an issue for the 502 timeout" → "The 502 timeout". */
export function commandTarget(text: string): string | null {
  const rest = text.trim().replace(COMMAND, '').replace(/\s*\(.*\)\s*$/, '').replace(/[.!]+$/, '').trim();
  if (rest === '' || /^(that|this|it|them)$/i.test(rest)) return null;
  return rest.charAt(0).toUpperCase() + rest.slice(1);
}

const NO_OWNER = /^(?:null|none|unknown|unassigned|n\/a|tbd|someone|everyone|the team|team|we|us)$/i;

/** An owner the card can show, or null (shown as Unassigned). */
export function normalizeOwner(owner: string | null | undefined): string | null {
  if (owner === undefined || owner === null) return null;
  const o = owner.trim();
  return o === '' || NO_OWNER.test(o) ? null : o;
}

/** The due phrase as said, with its date resolved in code against the meeting day. */
export function normalizeDue(
  raw: string | { phrase?: string | null; date?: string | null } | null | undefined,
  meetingDate: string,
): NoteBullet['due'] | undefined {
  if (raw === undefined || raw === null) return undefined;
  const phrase = (typeof raw === 'string' ? raw : (raw.phrase ?? '')).trim();
  if (phrase === '' || /^(null|none|n\/a)$/i.test(phrase)) return undefined;
  const modelDate = typeof raw === 'string' ? null : (raw.date ?? null);
  const date =
    resolveDue(phrase, meetingDate) ?? (modelDate !== null && /^\d{4}-\d{2}-\d{2}$/.test(modelDate) ? modelDate : null);
  return { phrase, date };
}

/**
 * A bullet resting only on lines too short to mean anything ("Cash card?", "Uh, yeah") in a
 * section that is not a decision or an action: the model turning ASR noise into content.
 */
export function restsOnNoise(bullet: { segmentIds: string[] }, lineText: (id: string) => string | undefined): boolean {
  const words = (t: string) => t.split(/\s+/).filter((w) => /[a-z0-9]/i.test(w)).length;
  const texts = bullet.segmentIds.map(lineText).filter((t): t is string => t !== undefined);
  return texts.length > 0 && texts.every((t) => words(t) < 3);
}

/** Words that open a sentence with a comma but are not a name ("Okay, can you…"). */
const NOT_NAMES = new Set([
  // Greetings, apologies, fillers and discourse words that open a call's sentences.
  'hi', 'hey', 'hello', 'hiya', 'sorry', 'excuse', 'pardon', 'actually', 'basically', 'honestly',
  'seriously', 'literally', 'listen', 'look', 'see', 'um', 'umm', 'uh', 'uhh', 'er', 'erm', 'ah',
  'oh', 'hmm', 'mm', 'okay', 'ok', 'so', 'well', 'yeah', 'yes', 'yep', 'yup', 'no', 'nope', 'right',
  'cool', 'nice', 'great', 'thanks', 'thank', 'please', 'sure', 'alright', 'wait', 'anyway',
  'anyways', 'also', 'and', 'but', 'or', 'if', 'just', 'then', 'now', 'next', 'first', 'last',
  'maybe', 'again', 'plus', 'quick', 'question', 'one', 'guys', 'everyone', 'everybody', 'all',
  'folks', 'team', 'people', 'friends', 'someone', 'somebody', 'anyone', 'boss', 'sir', 'madam',
  'bro', 'dude', 'man', 'buddy', 'mate', 'fine', 'good', 'perfect', 'awesome', 'done', 'agreed',
  // Hinglish fillers.
  'haan', 'han', 'ha', 'accha', 'achha', 'acha', 'arre', 'arey', 'are', 'bhai', 'yaar', 'ji', 'theek',
  'thik', 'chalo', 'dekho', 'suno', 'matlab', 'toh', 'to', 'na', 'nahi',
]);

/**
 * "Riya, can you take that?" → "Riya": the person a line addresses by name. Never a
 * greeting or filler ("Hi, can you hear me?", "Sorry, can you repeat that?").
 */
export function addressedName(text: string): string | null {
  const m = /(?:^|[.?!]\s+)([A-Z][a-z]{1,20}),\s+(?:can|could|will|would|you|please|do|are)\b/.exec(text);
  if (!m || NOT_NAMES.has(m[1]!.toLowerCase())) return null;
  return m[1]!;
}

/**
 * The reply takes on what was asked: "Yep, will do", "Yeah, I'll…", "Sure", "On it",
 * "Main kal tak kar dunga". A reply to "can you hear me?" is not acceptance.
 */
export function acceptsTask(text: string): boolean {
  const t = text.trim().toLowerCase();
  if (/\b(?:will do|on it|i'll|i will|i'm on it|consider it done|leave it (?:to|with) me)\b/.test(t)) return true;
  // "I can bump it", not "I can hear you".
  if (/\bi can (?!hear\b|see\b|follow\b|understand\b|tell\b)\w+/.test(t)) return true;
  if (/\bmain\b.*\b(?:kar|karta|karti|dunga|dungi|lunga|lungi|kardunga|kardungi)\b/.test(t)) return true;
  // A bare "Sure." / "Yep." / "Haan ji." — short, nothing else said.
  const words = t.split(/\s+/).filter((w) => /[a-z]/.test(w));
  return words.length <= 3 && /^(?:sure|yep|yeah|yes|okay|ok|haan|ji|done|absolutely|definitely)\b/.test(t);
}

/** "I'll do it", "I can bump it", "Main … kar dunga": the speaker takes the item. */
export function selfAssigns(text: string): boolean {
  // Any sentence of the line: "Haan, theek hai. Main kal tak index add kar dunga."
  return text
    .split(/(?<=[.!?])\s+/)
    .some((s) => /^(?:(?:yeah|yep|yes|sure|okay|ok|haan)[,.!]?\s+)*(?:i'll|i will|i can|i'm going to|main\b)/i.test(s.trim()));
}

const DUE_PHRASE =
  /\b(?:by (?:today|tonight|tomorrow|(?:this |next )?(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday)|end of (?:the )?(?:day|week|month)|eod|eow|next week|the \d{1,2}(?:st|nd|rd|th))|kal tak|this week|next week|end of (?:the )?(?:day|week|month)|tomorrow)\b/gi;

/** The deadlines said in a line, for an action item the model gave none. */
export function findDuePhrases(text: string): string[] {
  return [...text.matchAll(DUE_PHRASE)].map((m) => m[0].toLowerCase());
}

/** The platform's placeholder ("Google Meet meeting", "Zoom meeting 8123…"): replaceable once. */
export function isDefaultTitle(title: string): boolean {
  return /^(?:google meet|meet|microsoft teams|teams|zoom|discord|webex|untitled)(?: meeting)?(?: \d+)?$|^meeting$/i.test(
    title.trim(),
  );
}

/** A short title the header can carry: one line, no quotes, at most 60 characters. */
export function cleanTitle(raw: string | undefined): string | null {
  if (raw === undefined) return null;
  const t = raw.replace(/["“”]/g, '').replace(/\s+/g, ' ').trim();
  if (t.length < 3 || isDefaultTitle(t)) return null;
  return t.length > 60 ? `${t.slice(0, 57).trimEnd()}…` : t;
}
