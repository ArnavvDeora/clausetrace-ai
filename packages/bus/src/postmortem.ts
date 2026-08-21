import { z } from 'zod';
import type { Redis } from 'ioredis';

export const POSTMORTEM_STREAM = 'closure:postmortem';

export const ClosureJobSchema = z.object({
  incidentId: z.string().min(1),
});
export type ClosureJob = z.infer<typeof ClosureJobSchema>;

export interface ClosureEntry {
  seq: string;
  job: ClosureJob;
}

export async function publishClosure(redis: Redis, job: ClosureJob): Promise<string> {
  const valid = ClosureJobSchema.parse(job);
  const seq = await redis.xadd(POSTMORTEM_STREAM, '*', 'payload', JSON.stringify(valid));
  if (seq === null) throw new Error('xadd returned null');
  return seq;
}

export async function ensureClosureGroup(redis: Redis, group: string): Promise<void> {
  try {
    await redis.xgroup('CREATE', POSTMORTEM_STREAM, group, '$', 'MKSTREAM');
  } catch (err) {
    if (!(err instanceof Error) || !err.message.includes('BUSYGROUP')) throw err;
  }
}

export async function ackClosure(redis: Redis, group: string, seq: string): Promise<void> {
  await redis.xack(POSTMORTEM_STREAM, group, seq);
}

/**
 * Mirrors consumeControl's cancellation contract. A job stays pending until it is
 * acked, so a process that dies mid-generation leaves the work to be redelivered —
 * which is the whole reason closure enqueues rather than generating inline.
 */
export async function* consumeClosure(
  redis: Redis,
  group: string,
  consumer: string,
  blockMs: number,
  shouldContinue: () => boolean = () => true,
): AsyncIterable<ClosureEntry> {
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
      POSTMORTEM_STREAM,
      '>',
    )) as Array<[string, Array<[string, string[]]>]> | null;

    if (response === null) continue;

    for (const [, entries] of response) {
      for (const [seq, fields] of entries) {
        const raw = fields[1];
        if (raw === undefined) continue;

        const parsed = ClosureJobSchema.safeParse(JSON.parse(raw));
        if (!parsed.success) {
          // A malformed job will never become valid. Acking it stops it blocking the
          // group forever, and the cost is one incident's document rather than every
          // later one.
          console.warn(JSON.stringify({ msg: 'dropped malformed closure job', seq }));
          await redis.xack(POSTMORTEM_STREAM, group, seq);
          continue;
        }

        yield { seq, job: parsed.data };
      }
    }
  }
}
