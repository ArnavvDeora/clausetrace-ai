import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Redis } from 'ioredis';
import type { TranscriptSegment } from '@clausetrace/shared';
import {
  createRedis,
  streamKey,
  publishSegment,
  readRange,
  ensureGroup,
  consumeGroup,
  ackEntry,
} from '../src/stream.js';

let redis: Redis;
const incidentId = '3f8a1c2e-0000-4000-8000-00000000000b';

const seg = (externalId: string, text: string): TranscriptSegment => ({
  incidentId,
  externalId,
  speaker: 'Priya',
  text,
  isFinal: true,
  ts: '2026-08-09T14:32:10.000Z',
});

beforeAll(async () => {
  redis = createRedis();
  await redis.del(streamKey(incidentId));
});

afterAll(async () => {
  await redis.quit();
});

describe('publishSegment / readRange', () => {
  it('returns a redis stream id as the seq', async () => {
    const seq = await publishSegment(redis, seg('s1', 'one'));
    expect(seq).toMatch(/^\d+-\d+$/);
  });

  it('reads everything when afterSeq is null', async () => {
    await publishSegment(redis, seg('s2', 'two'));
    const all = await readRange(redis, incidentId, null, 100);
    expect(all.map((e) => e.segment.externalId)).toEqual(['s1', 's2']);
  });

  it('reads strictly after the given seq', async () => {
    const all = await readRange(redis, incidentId, null, 100);
    const first = all[0]!;
    const tail = await readRange(redis, incidentId, first.seq, 100);
    expect(tail.map((e) => e.segment.externalId)).toEqual(['s2']);
  });

  it('round-trips the segment payload intact', async () => {
    const all = await readRange(redis, incidentId, null, 100);
    expect(all[0]!.segment.text).toBe('one');
    expect(all[0]!.segment.speaker).toBe('Priya');
  });
});

describe('consumeGroup', () => {
  it('delivers pending entries to a consumer and stops after ack', async () => {
    await ensureGroup(redis, incidentId, 'g1');
    await publishSegment(redis, seg('s3', 'three'));

    const seen: string[] = [];
    const consumer = createRedis();
    for await (const entry of consumeGroup(consumer, incidentId, 'g1', 'c1', 50)) {
      seen.push(entry.segment.externalId);
      await ackEntry(redis, incidentId, 'g1', entry.seq);
      if (seen.length === 1) break;
    }
    await consumer.quit();
    expect(seen).toEqual(['s3']);
  });
});
