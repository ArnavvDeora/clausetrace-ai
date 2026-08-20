import { z } from 'zod';
import type { Redis } from 'ioredis';

export const CONTROL_STREAM = 'control:ingest';

export const ControlCommandSchema = z.object({
  type: z.enum(['join', 'leave']),
  incidentId: z.string().min(1),
  channelId: z.string().nullable(),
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
