// Named import, not default: under NodeNext, ioredis' CJS default resolves to a
// namespace, which TypeScript refuses to use as a type or constructor.
import { Redis } from 'ioredis';
import type { TranscriptSegment } from '@clausetrace/shared';

/**
 * Re-exported so consumers can type a client without depending on ioredis
 * directly — the bus owns that dependency.
 */
export type RedisClient = Redis;

const RETENTION_MS = 24 * 60 * 60 * 1000;

export interface StreamEntry {
  seq: string;
  segment: TranscriptSegment;
}

export function streamKey(meetingId: string): string {
  return `meeting:${meetingId}:events`;
}

export function createRedis(): Redis {
  return new Redis(process.env.REDIS_URL ?? 'redis://localhost:6380', {
    maxRetriesPerRequest: null,
  });
}

export async function publishSegment(redis: Redis, seg: TranscriptSegment): Promise<string> {
  const minId = `${Date.now() - RETENTION_MS}-0`;
  const seq = await redis.xadd(
    streamKey(seg.meetingId),
    'MINID',
    '~',
    minId,
    '*',
    'payload',
    JSON.stringify(seg),
  );
  if (seq === null) throw new Error('xadd returned null');
  return seq;
}

function toEntries(raw: Array<[string, string[]]>): StreamEntry[] {
  return raw.map(([seq, fields]) => {
    const idx = fields.indexOf('payload');
    const json = idx >= 0 ? fields[idx + 1] : undefined;
    if (json === undefined) throw new Error(`stream entry ${seq} has no payload field`);
    return { seq, segment: JSON.parse(json) as TranscriptSegment };
  });
}

export async function readRange(
  redis: Redis,
  meetingId: string,
  afterSeq: string | null,
  count: number,
): Promise<StreamEntry[]> {
  const start = afterSeq === null ? '-' : `(${afterSeq}`;
  const raw = (await redis.xrange(streamKey(meetingId), start, '+', 'COUNT', count)) as Array<
    [string, string[]]
  >;
  return toEntries(raw);
}

export async function ensureGroup(redis: Redis, meetingId: string, group: string): Promise<void> {
  try {
    await redis.xgroup('CREATE', streamKey(meetingId), group, '$', 'MKSTREAM');
  } catch (err) {
    if (!(err instanceof Error) || !err.message.includes('BUSYGROUP')) throw err;
  }
}

/**
 * `shouldContinue` is checked on every iteration, including the ones where the
 * blocking read returns nothing. Without it a caller could never stop an idle
 * consumer: a flag checked only in the `for await` body is unreachable while the
 * generator is looping on empty reads and yielding nothing. Stop latency is
 * bounded by `blockMs`.
 */
export async function* consumeGroup(
  redis: Redis,
  meetingId: string,
  group: string,
  consumer: string,
  blockMs: number,
  shouldContinue: () => boolean = () => true,
): AsyncIterable<StreamEntry> {
  const key = streamKey(meetingId);
  for (;;) {
    if (!shouldContinue()) return;

    const res = (await redis.xreadgroup(
      'GROUP',
      group,
      consumer,
      'COUNT',
      50,
      'BLOCK',
      blockMs,
      'STREAMS',
      key,
      '>',
    )) as Array<[string, Array<[string, string[]]>]> | null;

    if (res === null) continue;
    for (const [, raw] of res) {
      for (const entry of toEntries(raw)) {
        yield entry;
        if (!shouldContinue()) return;
      }
    }
  }
}

export async function ackEntry(
  redis: Redis,
  meetingId: string,
  group: string,
  seq: string,
): Promise<void> {
  await redis.xack(streamKey(meetingId), group, seq);
}

/**
 * When the worker last published anything for this meeting (the stream's newest entry
 * id is its millisecond timestamp), or null when the stream is empty or gone. The api
 * judges a meeting idle by this too, not only by the lines it managed to save.
 */
export async function lastEntryMs(redis: Redis, meetingId: string): Promise<number | null> {
  const entries = (await redis.xrevrange(streamKey(meetingId), '+', '-', 'COUNT', 1)) as Array<[string, string[]]>;
  const id = entries[0]?.[0];
  if (id === undefined) return null;
  const ms = Number(id.split('-')[0]);
  return Number.isFinite(ms) ? ms : null;
}
