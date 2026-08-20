import { z } from 'zod';

export const DeepgramResultsSchema = z.object({
  type: z.literal('Results'),
  is_final: z.boolean(),
  speech_final: z.boolean().default(false),
  channel: z.object({
    alternatives: z
      .array(z.object({ transcript: z.string(), confidence: z.number().optional() }))
      .min(1),
  }),
});
export type DeepgramResults = z.infer<typeof DeepgramResultsSchema>;

/**
 * Returns null for anything that is not a well-formed Results frame — Metadata,
 * SpeechStarted, UtteranceEnd, and malformed payloads are all uninteresting here,
 * and a bad frame must never take the connection down.
 */
export function parseDeepgramMessage(raw: string): DeepgramResults | null {
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    return null;
  }
  const parsed = DeepgramResultsSchema.safeParse(json);
  return parsed.success ? parsed.data : null;
}
