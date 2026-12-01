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
  lastEntryMs,
} from '../src/stream.js';

let redis: Redis;
const meetingId = '3f8a1c2e-0000-4000-8000-00000000000b';

const seg = (externalId: string, text: string): TranscriptSegment => ({
  meetingId,
  externalId,
  speaker: 'Priya',
  text,
  isFinal: true,
  ts: '2026-08-09T14:32:10.000Z',
});

beforeAll(async () => {
  redis = createRedis();
  await redis.del(streamKey(meetingId));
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
    const all = await readRange(redis, meetingId, null, 100);
    expect(all.map((e) => e.segment.externalId)).toEqual(['s1', 's2']);
  });

  it('reads strictly after the given seq', async () => {
    const all = await readRange(redis, meetingId, null, 100);
    const first = all[0]!;
    const tail = await readRange(redis, meetingId, first.seq, 100);
    expect(tail.map((e) => e.segment.externalId)).toEqual(['s2']);
  });

  it('round-trips the segment payload intact', async () => {
    const all = await readRange(redis, meetingId, null, 100);
    expect(all[0]!.segment.text).toBe('one');
    expect(all[0]!.segment.speaker).toBe('Priya');
  });
});

describe('consumeGroup', () => {
  it('delivers pending entries to a consumer and stops after ack', async () => {
    await ensureGroup(redis, meetingId, 'g1');
    await publishSegment(redis, seg('s3', 'three'));

    const seen: string[] = [];
    const consumer = createRedis();
    for await (const entry of consumeGroup(consumer, meetingId, 'g1', 'c1', 50)) {
      seen.push(entry.segment.externalId);
      await ackEntry(redis, meetingId, 'g1', entry.seq);
      if (seen.length === 1) break;
    }
    await consumer.quit();
    expect(seen).toEqual(['s3']);
  });
});

describe('lastEntryMs', () => {
  it('is when the worker last published for the meeting, or null with no stream', async () => {
    const other = '3f8a1c2e-0000-4000-8000-00000000000c';
    await redis.del(streamKey(other));
    expect(await lastEntryMs(redis, other)).toBeNull();
    const before = Date.now();
    await publishSegment(redis, { ...seg('le-1', 'still talking'), meetingId: other });
    const ms = await lastEntryMs(redis, other);
    expect(ms).toBeGreaterThanOrEqual(before - 5);
    expect(ms).toBeLessThanOrEqual(Date.now() + 5);
    await redis.del(streamKey(other));
  });
});
