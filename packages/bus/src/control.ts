import { z } from 'zod';
import type { Redis } from 'ioredis';

export const CONTROL_STREAM = 'control:ingest';

/** Where a meeting's audio comes from. Absent means the worker's AUDIO_SOURCE. */
export const AUDIO_PLATFORMS = ['discord', 'zoom', 'recall'] as const;
export type AudioPlatform = (typeof AUDIO_PLATFORMS)[number];

export const ControlCommandSchema = z.object({
  type: z.enum(['join', 'leave']),
  meetingId: z.string().min(1),
  channelId: z.string().nullable(),
  source: z.enum(AUDIO_PLATFORMS).optional(),
  /** What the worker needs to open a Zoom Realtime Media Stream (from meeting.rtms_started). */
  zoom: z
    .object({
      meetingUuid: z.string().min(1),
      rtmsStreamId: z.string().min(1),
      serverUrls: z.string().min(1),
    })
    .optional(),
  /** The secret Recall's bot must present when it connects to stream this meeting's audio. */
  recall: z.object({ token: z.string().min(16) }).optional(),
  /** The team's glossary (agenda, earlier entities, documents), boosted in the ASR. */
  keyterms: z.array(z.string().min(1).max(60)).max(100).optional(),
});
export type ControlCommand = z.infer<typeof ControlCommandSchema>;

export interface ControlEntry {
  seq: string;
  command: ControlCommand;
}

export async function publishControl(redis: Redis, cmd: ControlCommand): Promise<string> {
  const valid = ControlCommandSchema.parse(cmd);
  const seq = await redis.xadd(CONTROL_STREAM, '*', 'payload', JSON.stringify(valid));
  if (seq === null) throw new Error('xadd returned null');
  return seq;
}

export async function ensureControlGroup(redis: Redis, group: string): Promise<void> {
  try {
    await redis.xgroup('CREATE', CONTROL_STREAM, group, '$', 'MKSTREAM');
  } catch (err) {
    if (!(err instanceof Error) || !err.message.includes('BUSYGROUP')) throw err;
  }
}

export async function ackControl(redis: Redis, group: string, seq: string): Promise<void> {
  await redis.xack(CONTROL_STREAM, group, seq);
}

/** Mirrors consumeGroup's cancellation contract: shouldContinue is checked on every iteration. */
export async function* consumeControl(
  redis: Redis,
  group: string,
  consumer: string,
  blockMs: number,
  shouldContinue: () => boolean = () => true,
): AsyncIterable<ControlEntry> {
  for (;;) {
    if (!shouldContinue()) return;

    const res = (await redis.xreadgroup(
      'GROUP', group, consumer,
      'COUNT', 20,
      'BLOCK', blockMs,
      'STREAMS', CONTROL_STREAM, '>',
    )) as Array<[string, Array<[string, string[]]>]> | null;

    if (res === null) continue;
    for (const [, entries] of res) {
      for (const [seq, fields] of entries) {
        const idx = fields.indexOf('payload');
        const json = idx >= 0 ? fields[idx + 1] : undefined;
        if (json === undefined) continue;
        const parsed = ControlCommandSchema.safeParse(JSON.parse(json));
        // A malformed command must not kill the worker; skip and keep consuming.
        if (!parsed.success) continue;
        yield { seq, command: parsed.data };
        if (!shouldContinue()) return;
      }
    }
  }
}
