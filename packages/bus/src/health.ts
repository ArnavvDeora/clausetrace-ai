import { z } from 'zod';
import type { Redis } from 'ioredis';

export const ASR_HEALTH_STREAM = 'health:asr';

/**
 * §5.4 level 4. The ingest worker owns the transcriber, so it is the only process that
 * knows the audio stopped — and the api is the only one that can tell the room. A
 * transcript that simply stops looks identical to a room that went quiet, which is the
 * failure worth being loud about.
 */
export const AsrHealthSchema = z.object({
  incidentId: z.string().min(1),
  status: z.enum(['OK', 'DOWN']),
  /** Why, for the log. Null when it recovered. */
  reason: z.string().nullable(),
});
export type AsrHealth = z.infer<typeof AsrHealthSchema>;

export interface AsrHealthEntry {
  seq: string;
  report: AsrHealth;
}

export async function publishAsrHealth(redis: Redis, report: AsrHealth): Promise<string> {
  const valid = AsrHealthSchema.parse(report);
  const seq = await redis.xadd(ASR_HEALTH_STREAM, '*', 'payload', JSON.stringify(valid));
  if (seq === null) throw new Error('xadd returned null');
  return seq;
}

export async function ensureAsrHealthGroup(redis: Redis, group: string): Promise<void> {
  try {
    await redis.xgroup('CREATE', ASR_HEALTH_STREAM, group, '$', 'MKSTREAM');
  } catch (err) {
    if (!(err instanceof Error) || !err.message.includes('BUSYGROUP')) throw err;
  }
}

/** Mirrors consumeClosure's cancellation contract. */
export async function* consumeAsrHealth(
  redis: Redis,
  group: string,
  consumer: string,
  blockMs: number,
  shouldContinue: () => boolean = () => true,
): AsyncIterable<AsrHealthEntry> {
  await ensureAsrHealthGroup(redis, group);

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
      ASR_HEALTH_STREAM,
      '>',
    )) as Array<[string, Array<[string, string[]]>]> | null;

    if (response === null) continue;

    for (const [, entries] of response) {
      for (const [seq, fields] of entries) {
        const raw = fields[1];
        if (raw === undefined) continue;

        const parsed = AsrHealthSchema.safeParse(JSON.parse(raw));
        if (!parsed.success) {
          console.warn(JSON.stringify({ msg: 'dropped malformed asr health report', seq }));
          await redis.xack(ASR_HEALTH_STREAM, group, seq);
          continue;
        }

        await redis.xack(ASR_HEALTH_STREAM, group, seq);
        yield { seq, report: parsed.data };
      }
    }
  }
}
