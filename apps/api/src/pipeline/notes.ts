import { z } from 'zod';
import { completeJson, type Llm } from '@clausetrace/llm';
import type { Playbook } from '@clausetrace/playbooks';
import type { MeetingNotes, NotesUpdateEvent, TranscriptSegmentEvent } from '@clausetrace/shared';

export interface NotesEngineDeps {
  meetingId: string;
  llm: Llm;
  /** Read per update: the type can change mid-meeting, and the sections with it. */
  playbook: () => Promise<Playbook>;
  initial?: { version: number; notes: MeetingNotes } | null;
  save: (version: number, notes: MeetingNotes) => Promise<void>;
  emit: (event: NotesUpdateEvent) => void;
  everySegments?: number;
  everyMs?: number;
  maxMs?: number;
  now?: () => number;
  onError?: (err: unknown) => void;
}

export interface NotesEngine {
  add(segment: TranscriptSegmentEvent): void;
  /** Timer entry point: updates when enough lines, or enough time, have built up. */
  tick(): Promise<void>;
  /** Updates now if anything is waiting. Used at close, so the last words count. */
  flush(): Promise<void>;
  readonly intervalMs: number;
}

const AnswerSchema = z.object({
  sections: z.record(
    z.string(),
    z.array(
      z.object({
        text: z.string().min(1),
        segmentIds: z.array(z.string()),
        owner: z.string().nullable().optional(),
      }),
    ),
  ),
});

function systemPrompt(playbook: Playbook): string {
  const sections = playbook.sections.map((s) => `- ${s.key} (${s.title}): ${s.hint}`).join('\n');
  return [
    `You keep the live notes of a ${playbook.label.toLowerCase()} meeting while it happens.`,
    'You get the current notes and the newest transcript lines, each prefixed with its id in brackets.',
    'Return the complete updated notes as JSON: {"sections": {"<key>": [{"text", "segmentIds", "owner"}]}}.',
    `Use only these section keys:\n${sections}`,
    'Keep every bullet from the current notes that is still true; add what the new lines establish; merge duplicates.',
    'Remove an open question once the lines answer it: an answered question is a decision or a discussion point, not open.',
    'Every bullet cites the ids of the lines it comes from in segmentIds. Never write anything the lines do not say.',
    'owner is the person who will do an action item, or null. Write bullets as short plain sentences.',
  ].join('\n');
}

/**
 * Rolling notes: each update is (current notes + new lines) → whole new notes, so the
 * cost of a call stays flat however long the meeting runs.
 */
export function createNotesEngine(deps: NotesEngineDeps): NotesEngine {
  const everySegments = deps.everySegments ?? 8;
  const everyMs = deps.everyMs ?? 30_000;
  const maxMs = deps.maxMs ?? 60_000;
  const now = deps.now ?? Date.now;

  let pending: TranscriptSegmentEvent[] = [];
  const known = new Set<string>();
  let notes: MeetingNotes = deps.initial?.notes ?? {};
  let version = deps.initial?.version ?? 0;
  let interval = everyMs;
  let lastRun = now();
  let running: Promise<void> | null = null;

  async function update(): Promise<void> {
    if (pending.length === 0) return;
    const batch = pending;
    pending = [];
    lastRun = now();
    try {
      const playbook = await deps.playbook();
      const lines = batch
        .map((s) => `[${s.segmentId}] ${s.speaker ?? 'Unknown'}: ${s.text}`)
        .join('\n');
      const { value } = await completeJson(
        deps.llm,
        {
          tag: 'notes',
          maxTokens: 1500,
          messages: [
            { role: 'system', content: systemPrompt(playbook) },
            {
              role: 'user',
              content: `Current notes:\n${JSON.stringify(notes)}\n\nNew transcript lines:\n${lines}`,
            },
          ],
        },
        AnswerSchema,
      );

      // The citation guard: ids are checked against what was actually said here.
      const next: MeetingNotes = {};
      for (const section of playbook.sections) {
        next[section.key] = (value.sections[section.key] ?? [])
          .map((b) => ({ ...b, segmentIds: b.segmentIds.filter((id) => known.has(id)) }))
          .filter((b) => b.segmentIds.length > 0)
          .map((b) => (b.owner === undefined ? { text: b.text, segmentIds: b.segmentIds } : b));
      }

      notes = next;
      version += 1;
      interval = everyMs;
      await deps.save(version, notes);
      deps.emit({
        type: 'notes:update',
        meetingId: deps.meetingId,
        seq: `${now()}-0`,
        version,
        notes,
      });
    } catch (err: unknown) {
      // The lines are not lost: they go back in front of anything newer, and the
      // interval stretches so a rate-limited provider gets room to recover.
      pending = [...batch, ...pending];
      interval = Math.min(interval * 2, maxMs);
      deps.onError?.(err);
    }
  }

  function run(): Promise<void> {
    running ??= update().finally(() => {
      running = null;
    });
    return running;
  }

  return {
    add(segment) {
      if (!segment.isFinal) return;
      known.add(segment.segmentId);
      pending.push(segment);
    },
    async tick() {
      if (running) return;
      if (pending.length >= everySegments || (pending.length > 0 && now() - lastRun >= interval)) {
        await run();
      }
    },
    async flush() {
      if (running) await running;
      await run();
    },
    get intervalMs() {
      return interval;
    },
  };
}
