import type { IncidentState } from '@clausetrace/shared';

export interface StateSuggestion {
  state: IncidentState;
  /** The phrase that matched. Shown to the commander, who then judges it. */
  rationale: string;
}

/**
 * Ordered latest-stage first: a segment that says the fix went out *and* that the
 * numbers recovered describes a room that is already watching, and suggesting
 * MITIGATING there would be a step behind the people in it.
 */
const RULES: Array<{ state: IncidentState; phrases: RegExp[] }> = [
  {
    state: 'RESOLVED',
    phrases: [
      /calling it resolved/,
      /marking (?:it|this) resolved/,
      /we're all clear/,
      /incident is (?:over|closed)/,
    ],
  },
  {
    state: 'MONITORING',
    phrases: [
      /back to normal/,
      /watching the (?:graphs|dashboards|metrics)/,
      /keeping an eye on/,
      /recovered/,
    ],
  },
  {
    state: 'MITIGATING',
    phrases: [
      /rolling back/,
      /deploy(?:ing|ed) the fix/,
      /failing over/,
      /scaled up/,
      /mitigat(?:ing|ed)/,
    ],
  },
  {
    state: 'INVESTIGATING',
    phrases: [/digging into/, /looking at the logs/, /trying to reproduce/, /still investigating/],
  },
];

/**
 * Phrases that turn a statement into a proposal, a question, or a memory. Without
 * this guard "should we roll back?" reads exactly like "we're rolling back", and a
 * suggestion that fires on the question rather than the decision is worse than none —
 * the commander learns to ignore the whole feature.
 */
const NOT_A_DECISION = [
  /\?/,
  /\bthought about\b/,
  /\bmaybe\b/,
  /\bshould we\b/,
  /\bwe could\b/,
  /\bif we\b/,
  /\blast (?:week|month|time)\b/,
  /\byesterday\b/,
];

export function suggestStateFromTranscript(text: string): StateSuggestion | null {
  const lowered = text.toLowerCase();
  if (lowered.trim().length === 0) return null;
  if (NOT_A_DECISION.some((re) => re.test(lowered))) return null;

  for (const rule of RULES) {
    for (const phrase of rule.phrases) {
      const match = phrase.exec(lowered);
      if (match) return { state: rule.state, rationale: match[0] };
    }
  }

  return null;
}
