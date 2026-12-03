import { z } from 'zod';
import { completeJson, type Llm } from '@clausetrace/llm';
import { documentKindLabel, type ContradictionEvent, type MeetingNotes } from '@clausetrace/shared';
import type { Match } from '../retrieval/search.js';
import { quoted } from './untrusted.js';

export interface ContradictionCheckerDeps {
  meetingId: string;
  llm: Llm;
  /** The team's nearest earlier decisions to this text, scoped by the caller. */
  similarDecisions: (text: string) => Promise<Match[]>;
  /** The team's nearest document passages to this text. Absent: decisions only. */
  similarDocuments?: (text: string) => Promise<Match[]>;
  emit: (event: ContradictionEvent) => void;
  now?: () => number;
  onError?: (err: unknown) => void;
}

export interface ContradictionChecker {
  check(notes: MeetingNotes): Promise<void>;
}

const VerdictSchema = z.object({
  verdicts: z.array(
    z.object({
      n: z.number().int(),
      relation: z.enum(['contradicts', 'updates', 'consistent']),
      reason: z.string().min(1),
    }),
  ),
});

const SYSTEM_PROMPT = [
  'You compare a decision a team just made with decisions it made before and with rules written in its documents.',
  'For each numbered earlier decision, say whether the new one:',
  '- contradicts it (it picks a different option for the same question, so both cannot be true at once),',
  '- updates it (it keeps the earlier choice but changes a detail of it: a number, a limit, a date, a scope), or',
  '  A new value for the same setting (a price, a retention period, a limit, a deadline, how widely something applies)',
  '  is always an update, never a contradiction, even though the old and new values cannot both hold.',
  '- is consistent with it (agrees, or is about something else).',
  'Judge only what the texts say. Reply with JSON: {"verdicts": [{"n", "relation", "reason"}]}, one short reason each.',
].join('\n');

/** How many earlier decisions a new one is weighed against. */
const CANDIDATES = 3;

/** A passage this far from the decision is about something else; weighing it costs a call for nothing. */
export const DOCUMENT_MIN_SIMILARITY = 0.55;
export const DOCUMENT_CANDIDATES = 2;

export function createContradictionChecker(deps: ContradictionCheckerDeps): ContradictionChecker {
  const now = deps.now ?? Date.now;
  const checked = new Set<string>();

  async function checkOne(decision: { text: string; segmentIds: string[] }): Promise<void> {
    const decisions = (await deps.similarDecisions(decision.text)).slice(0, CANDIDATES);
    const documents = deps.similarDocuments
      ? (await deps.similarDocuments(decision.text))
          .filter((m) => (m.signals.semantic ?? m.score) >= DOCUMENT_MIN_SIMILARITY)
          .slice(0, DOCUMENT_CANDIDATES)
      : [];
    const candidates = [...decisions, ...documents];
    if (candidates.length === 0) return;

    const earlier = candidates
      .map((m, i) =>
        m.source === 'DOCUMENT'
          ? `[${i + 1}] From ${quoted(m.title)}${m.documentKind && m.documentKind !== 'other' ? ` (${documentKindLabel(m.documentKind)})` : ''}: "${quoted(m.context)}"`
          : `[${i + 1}] ${m.title} (${m.createdAt.slice(0, 10)})`,
      )
      .join('\n');
    const { value } = await completeJson(
      deps.llm,
      {
        tag: 'contradict',
        maxTokens: 400,
        messages: [
          { role: 'system', content: SYSTEM_PROMPT },
          {
            role: 'user',
            content: `New decision: ${decision.text}\n\nEarlier decisions and documented rules:\n${earlier}`,
          },
        ],
      },
      VerdictSchema,
    );

    for (const v of value.verdicts) {
      const previous = candidates[v.n - 1];
      // A verdict about a source the model was not shown is not evidence of anything.
      if (previous === undefined || v.relation === 'consistent') continue;
      deps.emit({
        type: 'memory:contradiction',
        meetingId: deps.meetingId,
        seq: `${now()}-0`,
        decision: decision.text,
        segmentIds: decision.segmentIds,
        relation: v.relation,
        reason: v.reason,
        previous: {
          docId: previous.docId,
          title: previous.title,
          date: previous.createdAt.slice(0, 10),
          meetingId: previous.meetingId,
          kind: previous.source === 'DOCUMENT' ? 'document' : 'decision',
          locator: previous.source === 'DOCUMENT' ? previous.rootCause || null : null,
          excerpt: previous.source === 'DOCUMENT' ? previous.context : null,
          docKind: previous.source === 'DOCUMENT' ? (previous.documentKind ?? null) : null,
        },
      });
    }
  }

  return {
    async check(notes) {
      for (const decision of notes.decisions ?? []) {
        if (checked.has(decision.text)) continue;
        // Marked before the call so a slow check is not started twice by the next
        // update, and unmarked on failure so the next update tries it again.
        checked.add(decision.text);
        try {
          await checkOne(decision);
        } catch (err: unknown) {
          checked.delete(decision.text);
          deps.onError?.(err);
        }
      }
    },
  };
}
