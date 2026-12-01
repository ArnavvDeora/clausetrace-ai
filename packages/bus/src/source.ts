import { z } from 'zod';
import type { Redis } from 'ioredis';

export const SOURCE_STATUS_STREAM = 'health:source';

/**
 * The worker hears a meeting's audio connection come and go (Recall's bot socket); only
 * the api can close the meeting. ENDED starts the api's grace period, RESUMED cancels it.
 */
export const SourceStatusSchema = z.object({
  meetingId: z.string().min(1),
  status: z.enum(['ENDED', 'RESUMED']),
  reason: z.string().nullable(),
});
export type SourceStatus = z.infer<typeof SourceStatusSchema>;

export interface SourceStatusEntry {
  seq: string;
  report: SourceStatus;
}

export async function publishSourceStatus(redis: Redis, report: SourceStatus): Promise<string> {
  const valid = SourceStatusSchema.parse(report);
  const seq = await redis.xadd(SOURCE_STATUS_STREAM, '*', 'payload', JSON.stringify(valid));
  if (seq === null) throw new Error('xadd returned null');
  return seq;
}

export async function ensureSourceStatusGroup(redis: Redis, group: string): Promise<void> {
  try {
    await redis.xgroup('CREATE', SOURCE_STATUS_STREAM, group, '$', 'MKSTREAM');
  } catch (err) {
    if (!(err instanceof Error) || !err.message.includes('BUSYGROUP')) throw err;
  }
}

/** Mirrors consumeAsrHealth. */
export async function* consumeSourceStatus(
  redis: Redis,
  group: string,
  consumer: string,
  blockMs: number,
  shouldContinue: () => boolean = () => true,
): AsyncIterable<SourceStatusEntry> {
  await ensureSourceStatusGroup(redis, group);
  for (;;) {
    if (!shouldContinue()) return;
    const response = (await redis.xreadgroup(
      'GROUP',
      group,
      consumer,
      'COUNT',
      10,
      'BLOCK',
      blockMs,
      'STREAMS',
      SOURCE_STATUS_STREAM,
      '>',
    )) as Array<[string, Array<[string, string[]]>]> | null;
    if (response === null) continue;
    for (const [, entries] of response) {
      for (const [seq, fields] of entries) {
        await redis.xack(SOURCE_STATUS_STREAM, group, seq);
        const raw = fields[1];
        if (raw === undefined) continue;
        let json: unknown;
        try {
          json = JSON.parse(raw);
        } catch {
          continue;
        }
        const parsed = SourceStatusSchema.safeParse(json);
        if (!parsed.success) {
          console.warn(JSON.stringify({ msg: 'dropped malformed source status', seq }));
          continue;
        }
        yield { seq, report: parsed.data };
      }
    }
  }
}
