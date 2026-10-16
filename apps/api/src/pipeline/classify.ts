import { z } from 'zod';
import { completeJson, type Llm } from '@clausetrace/llm';
import { PLAYBOOKS, PLAYBOOK_IDS, type PlaybookId } from '@clausetrace/playbooks';
import type { MeetingTypeEvent, TranscriptSegmentEvent } from '@clausetrace/shared';

export interface ClassifierDeps {
  meetingId: string;
  llm: Llm;
  currentSource: () => Promise<'ai' | 'user'>;
  /** False when a person chose while the model was thinking. */
  setType: (type: PlaybookId, confidence: number) => Promise<boolean>;
  emit: (event: MeetingTypeEvent) => void;
  firstAfterMs?: number;
  minWords?: number;
  recheckAfterMs?: number;
  confident?: number;
  now?: () => number;
  onError?: (err: unknown) => void;
}

export interface Classifier {
  add(segment: TranscriptSegmentEvent): Promise<void>;
}

const AnswerSchema = z.object({
  type: z.enum(PLAYBOOK_IDS),
  confidence: z.number().min(0).max(1),
  reason: z.string().min(1),
});

const SYSTEM_PROMPT = [
  'You decide what kind of meeting this is from how it opens.',
  ...PLAYBOOK_IDS.map((id) => `- ${id}: ${PLAYBOOKS[id].description}`),
  'Reply with JSON: {"type", "confidence" (0 to 1), "reason" (one short sentence a participant would recognise)}.',
].join('\n');

/**
 * Driven by the transcript rather than a timer: a meeting that has gone quiet has
 * nothing new to classify, and the test can step a clock instead of waiting on one.
 */
export function createClassifier(deps: ClassifierDeps): Classifier {
  const firstAfterMs = deps.firstAfterMs ?? 60_000;
  const minWords = deps.minWords ?? 40;
  const recheckAfterMs = deps.recheckAfterMs ?? 180_000;
  const confident = deps.confident ?? 0.7;
  const now = deps.now ?? Date.now;

  const lines: string[] = [];
  let words = 0;
  let startedAt: number | null = null;
  let runs = 0;
  let lastConfidence = 0;
  let done = false;
  let busy = false;

  async function classify(): Promise<void> {
    busy = true;
    try {
      if ((await deps.currentSource()) === 'user') {
        done = true;
        return;
      }
      const { value } = await completeJson(
        deps.llm,
        {
          tag: 'classify',
          maxTokens: 200,
          messages: [
            { role: 'system', content: SYSTEM_PROMPT },
            { role: 'user', content: lines.join('\n') },
          ],
        },
        AnswerSchema,
      );
      runs += 1;
      lastConfidence = value.confidence;
      if (value.confidence >= confident || runs >= 2) done = true;
      if (!(await deps.setType(value.type, value.confidence))) {
        done = true;
        return;
      }
      deps.emit({
        type: 'meeting:type',
        meetingId: deps.meetingId,
        seq: `${now()}-0`,
        meetingType: value.type,
        source: 'ai',
        confidence: value.confidence,
        reason: value.reason,
      });
    } catch (err: unknown) {
      deps.onError?.(err);
    } finally {
      busy = false;
    }
  }

  return {
    async add(segment) {
      if (!segment.isFinal || done) return;
      startedAt ??= now();
      lines.push(`${segment.speaker ?? 'Unknown'}: ${segment.text}`);
      words += segment.text.split(/\s+/).filter(Boolean).length;
      if (busy) return;
      const elapsed = now() - startedAt;
      const due =
        runs === 0
          ? elapsed >= firstAfterMs && words >= minWords
          : lastConfidence < confident && elapsed >= recheckAfterMs;
      if (due) await classify();
    },
  };
}
