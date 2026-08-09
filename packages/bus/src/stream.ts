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

export function streamKey(incidentId: string): string {
  return `incident:${incidentId}:events`;
}

export function createRedis(): Redis {
  return new Redis(process.env.REDIS_URL ?? 'redis://localhost:6380', {
    maxRetriesPerRequest: null,
  });
}

export async function publishSegment(redis: Redis, seg: TranscriptSegment): Promise<string> {
  const minId = `${Date.now() - RETENTION_MS}-0`;
  const seq = await redis.xadd(
    streamKey(seg.incidentId),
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
  incidentId: string,
  afterSeq: string | null,
  count: number,
): Promise<StreamEntry[]> {
  const start = afterSeq === null ? '-' : `(${afterSeq}`;
  const raw = (await redis.xrange(streamKey(incidentId), start, '+', 'COUNT', count)) as Array<
    [string, string[]]
  >;
  return toEntries(raw);
}

export async function ensureGroup(redis: Redis, incidentId: string, group: string): Promise<void> {
  try {
    await redis.xgroup('CREATE', streamKey(incidentId), group, '$', 'MKSTREAM');
  } catch (err) {
    if (!(err instanceof Error) || !err.message.includes('BUSYGROUP')) throw err;
  }
}

export async function* consumeGroup(
  redis: Redis,
  incidentId: string,
  group: string,
  consumer: string,
  blockMs: number,
): AsyncIterable<StreamEntry> {
  const key = streamKey(incidentId);
  for (;;) {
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
      for (const entry of toEntries(raw)) yield entry;
    }
  }
}

export async function ackEntry(
  redis: Redis,
  incidentId: string,
  group: string,
  seq: string,
): Promise<void> {
  await redis.xack(streamKey(incidentId), group, seq);
}
