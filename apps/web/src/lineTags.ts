import type { TranscriptSegmentEvent } from '@clausetrace/shared';

/**
 * Rule-based line tags (CT-09). Computed in the browser from the words of the line:
 * no server round trip and no model, so a tag appears the moment the line does, and a
 * wrong one costs nothing but a glance. Order is priority: a line that is a question
 * about a fix is a question, a line that decides is a decision whatever else it says.
 */
export type LineTag = 'issue' | 'fix' | 'decision' | 'action' | 'question' | 'info';

export const LINE_TAGS: readonly LineTag[] = ['issue', 'fix', 'decision', 'action', 'question', 'info'];

/** A decision being put off is the opposite of a decision. */
const DEFERRAL = /\b(?:decide|decision)\b[^.?!]*\b(?:next time|later|tomorrow|next week)\b|\bnot sure yet\b/i;

/**
 * Decision phrasing is deliberately narrow: "let's do a quick intro" and "we stay late"
 * are not decisions. A decision names itself ("let's decide", "that's final") or points
 * at the thing chosen ("we stay on Postgres", "let's do both").
 */
const DECISION =
  /\blet'?s decide\b|\bwe stay on\b|\bthat'?s final\b|\blet'?s do (?:both|it that way|that|this)\b|\bwe(?:'ll| will) go with\b|\bwe(?:'ve| have) decided\b|\bdecided to\b|\bagreed\b/i;

/** A request that hands work over. "Can you see my screen?" does not. */
const ASSIGN =
  /\b(?:can|could|would) you (?:please )?(?:take|fix|do|add|open|file|create|make|update|send|write|look|handle|own|set up|deploy|review|bump|ship|prepare|draft|follow|check (?:the|that|this|on))\b/i;
const ACTION =
  /\bi'?ll (?!be\b|have\b|say\b|tell\b|think\b|admit\b|try to be\b)|\bi will (?!be\b|have\b|say\b|tell\b|think\b|admit\b)|\bwill do\b|\bby (?:monday|tuesday|wednesday|thursday|friday|saturday|sunday|tomorrow|eod|end of)\b|\baction item\b|\b(?:open|make|file|create) (?:a|an) (?:ticket|issue)\b/i;
const QUESTION = /\?|\bshould we\b|\bdo we\b|\bdoes (?:it|that|this)\b|\bare we\b/i;
/** Verbs that say a fix is being made; these win over problem words in the same line. */
const FIX_VERB =
  /\bfix(?:ed|es)?\b|\badd (?:an? )?(?:composite )?index\b|\bbump\b|\bpatch\b|\broll ?back\b|\bworkaround\b|\bhotfix\b/i;
/** A bare noun like "cache" is only a weak hint of a fix; a problem word outranks it. */
const FIX_WEAK = /\bcache\b/i;
const ISSUE_STRONG =
  /\bcrash\w*|\bslow\b|\bfail(?:s|ed|ing|ure)?\b|\berrors?\b|\bbug\b|\bbroken\b|\boutage\b|\bexception\b|\bcomplain\w*|\b(?:is|was|are|went|goes|gone|keeps going) down\b|\bstale\b/i;
const ISSUE_WEAK = /\btime[\s-]?outs?\b|\btim(?:e|ing) out\b/i;

export function tagLine(text: string): LineTag {
  if (DECISION.test(text) && !DEFERRAL.test(text)) return 'decision';
  if (ASSIGN.test(text)) return 'action';
  if (QUESTION.test(text)) return 'question';
  if (ACTION.test(text)) return 'action';
  if (FIX_VERB.test(text)) return 'fix';
  if (ISSUE_STRONG.test(text)) return 'issue';
  if (FIX_WEAK.test(text)) return 'fix';
  if (ISSUE_WEAK.test(text)) return 'issue';
  return 'info';
}

// ---------------------------------------------------------------- merging (CT-14)

/** Consecutive final lines by one speaker this close together read as one thought. */
export const MERGE_WINDOW_MS = 5_000;
/** A card shows its time only once the clock has moved this far from the last one shown. */
export const TIME_STEP_MS = 60_000;

type Line = Pick<TranscriptSegmentEvent, 'segmentId' | 'speaker' | 'ts' | 'isFinal'>;

export interface LineGroup<T extends Line> {
  speaker: string | null;
  /** Time of the group's first line. */
  ts: string;
  lines: T[];
}

const ms = (iso: string): number => new Date(iso).getTime();

export function groupSegments<T extends Line>(segments: readonly T[]): LineGroup<T>[] {
  const groups: LineGroup<T>[] = [];
  for (const s of segments) {
    const g = groups.at(-1);
    const prev = g?.lines.at(-1);
    const gap = prev ? ms(s.ts) - ms(prev.ts) : Infinity;
    if (g && prev && g.speaker === s.speaker && prev.isFinal && s.isFinal && gap >= 0 && gap <= MERGE_WINDOW_MS) {
      g.lines.push(s);
    } else {
      groups.push({ speaker: s.speaker, ts: s.ts, lines: [s] });
    }
  }
  return groups;
}

/** Which groups print their time: the first, then whenever it moved > a minute since the last printed. */
export function showTime<T extends Line>(groups: readonly LineGroup<T>[]): boolean[] {
  let last: number | null = null;
  return groups.map((g) => {
    const t = ms(g.ts);
    if (Number.isNaN(t)) return false;
    if (last === null || Math.abs(t - last) > TIME_STEP_MS) {
      last = t;
      return true;
    }
    return false;
  });
}
