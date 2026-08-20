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
      incidentId: '3f8a1c2e-0000-4000-8000-000000000030',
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
      incidentId: '3f8a1c2e-0000-4000-8000-000000000031',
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
      publishControl(redis, { type: 'explode', incidentId: 'x', channelId: null }),
    ).rejects.toThrow();
  });
});
