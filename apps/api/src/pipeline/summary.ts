import { z } from 'zod';
import { completeJson, type Llm } from '@clausetrace/llm';
import type { Playbook } from '@clausetrace/playbooks';
import type { MeetingNotes } from '@clausetrace/shared';

export interface SummaryInput {
  title: string;
  playbook: Playbook;
  notes: MeetingNotes;
  /** "Speaker: text" lines, oldest first. */
  transcript: string[];
}

/** The tail of a long meeting is where its conclusions are; the notes carry the rest. */
const TRANSCRIPT_CHARS = 6_000;

const AnswerSchema = z.object({ summary: z.string().min(20) });

/** Deterministic, so a closed meeting always has a summary whether or not a model answered. */
export function templateSummary(input: SummaryInput): string {
  const parts: string[] = [];
  for (const section of input.playbook.sections) {
    const bullets = input.notes[section.key] ?? [];
    if (bullets.length === 0) continue;
    const items = bullets.map((b) => (b.owner ? `${b.text} (${b.owner})` : b.text));
    parts.push(`${section.title}: ${items.join('; ')}.`);
  }
  const head = `${input.playbook.label} meeting "${input.title}".`;
  return parts.length === 0 ? `${head} No notes were taken.` : `${head} ${parts.join(' ')}`;
}

export async function generateSummary(
  llm: Llm | null,
  input: SummaryInput,
): Promise<{ summary: string; generatedBy: 'llm' | 'template_fallback' }> {
  if (llm === null) return { summary: templateSummary(input), generatedBy: 'template_fallback' };
  const transcript = input.transcript.join('\n').slice(-TRANSCRIPT_CHARS);
  try {
    const { value } = await completeJson(
      llm,
      {
        tag: 'summary',
        maxTokens: 400,
        messages: [
          {
            role: 'system',
            content: [
              `You summarise a ${input.playbook.label.toLowerCase()} meeting for a teammate who missed it.`,
              'Write 3 to 5 sentences of plain prose: what was decided and the reasons given for it, who will do what, and what is still open.',
              // The summary is the memory later "why?" questions are answered from.
              'Keep the reasons: a decision remembered without its reason is half a memory.',
              'Never call a question open if the meeting went on to answer it.',
              'Write in English even if the meeting mixed languages (Hinglish); keep names and technical terms as said.',
              'Use only what the notes and transcript say. Reply with JSON: {"summary"}.',
            ].join(' '),
          },
          {
            role: 'user',
            content: `Meeting: ${input.title}\n\nNotes:\n${JSON.stringify(input.notes)}\n\nTranscript (end):\n${transcript}`,
          },
        ],
      },
      AnswerSchema,
    );
    return { summary: value.summary, generatedBy: 'llm' };
  } catch {
    return { summary: templateSummary(input), generatedBy: 'template_fallback' };
  }
}
