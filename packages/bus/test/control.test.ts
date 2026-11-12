import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import {
  createRedis,
  CONTROL_STREAM,
  publishControl,
  ensureControlGroup,
  consumeControl,
  ackControl,
  type RedisClient,
} from '../src/index.js';

let redis: RedisClient;

beforeAll(async () => {
  redis = createRedis();
  await redis.del(CONTROL_STREAM);
});
afterAll(async () => {
  await redis.quit();
});

describe('control stream', () => {
  it('round-trips a join command', async () => {
    await ensureControlGroup(redis, 'g-join');
    const seq = await publishControl(redis, {
      type: 'join',
      meetingId: '3f8a1c2e-0000-4000-8000-000000000030',
      channelId: 'chan-1',
    });
    expect(seq).toMatch(/^\d+-\d+$/);

    const consumer = createRedis();
    let stop = false;
    const seen: string[] = [];
    for await (const e of consumeControl(consumer, 'g-join', 'c1', 100, () => !stop)) {
      seen.push(e.command.type);
      await ackControl(redis, 'g-join', e.seq);
      stop = true;
    }
    await consumer.quit();
    expect(seen).toEqual(['join']);
  });

  it('carries a null channelId on leave', async () => {
    await ensureControlGroup(redis, 'g-leave');
    await publishControl(redis, {
      type: 'leave',
      meetingId: '3f8a1c2e-0000-4000-8000-000000000031',
      channelId: null,
    });

    const consumer = createRedis();
    let stop = false;
    const cmds: Array<{ type: string; channelId: string | null }> = [];
    for await (const e of consumeControl(consumer, 'g-leave', 'c1', 100, () => !stop)) {
      cmds.push({ type: e.command.type, channelId: e.command.channelId });
      await ackControl(redis, 'g-leave', e.seq);
      stop = true;
    }
    await consumer.quit();
    expect(cmds).toEqual([{ type: 'leave', channelId: null }]);
  });

  it('rejects an unknown command type at publish time', async () => {
    await expect(
      // @ts-expect-error deliberately invalid
      publishControl(redis, { type: 'explode', meetingId: 'x', channelId: null }),
    ).rejects.toThrow();
  });
});

describe('control stream: where the audio comes from', () => {
  it('carries a Zoom stream’s connection details to the worker', async () => {
    await ensureControlGroup(redis, 'g-zoom');
    await publishControl(redis, {
      type: 'join',
      meetingId: '3f8a1c2e-0000-4000-8000-000000000031',
      channelId: null,
      source: 'zoom',
      zoom: { meetingUuid: 'u==', rtmsStreamId: 's1', serverUrls: 'wss://zoom.example/sig' },
    });
    const consumer = createRedis();
    let stop = false;
    const seen: unknown[] = [];
    for await (const e of consumeControl(consumer, 'g-zoom', 'c1', 100, () => !stop)) {
      seen.push(e.command);
      await ackControl(redis, 'g-zoom', e.seq);
      stop = true;
    }
    await consumer.quit();
    expect(seen[0]).toMatchObject({
      source: 'zoom',
      zoom: { meetingUuid: 'u==', rtmsStreamId: 's1', serverUrls: 'wss://zoom.example/sig' },
    });
  });

  it('rejects a source it does not know', async () => {
    await expect(
      publishControl(redis, {
        type: 'join',
        meetingId: 'm',
        channelId: null,
        source: 'skype' as never,
      }),
    ).rejects.toThrow();
  });
});
