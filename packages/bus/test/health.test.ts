import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import {
  createRedis,
  publishAsrHealth,
  consumeAsrHealth,
  ensureAsrHealthGroup,
  ASR_HEALTH_STREAM,
} from '../src/index.js';
import type { RedisClient } from '../src/index.js';

let redis: RedisClient;

beforeAll(() => {
  redis = createRedis();
});
afterAll(async () => {
  await redis.quit();
});
beforeEach(async () => {
  await redis.del(ASR_HEALTH_STREAM);
});

describe('publishAsrHealth', () => {
  it('records that transcription stopped', async () => {
    const seq = await publishAsrHealth(redis, {
      incidentId: '3f8a1c2e-0000-4000-8000-000000000010',
      status: 'DOWN',
      reason: 'deepgram socket closed',
    });
    expect(seq).toMatch(/^\d+-\d+$/);
  });

  it('records that it came back', async () => {
    const seq = await publishAsrHealth(redis, {
      incidentId: '3f8a1c2e-0000-4000-8000-000000000010',
      status: 'OK',
      reason: null,
    });
    expect(seq).toMatch(/^\d+-\d+$/);
  });

  it('refuses a payload that is not a health report', async () => {
    await expect(
      publishAsrHealth(redis, {
        incidentId: '3f8a1c2e-0000-4000-8000-000000000010',
        // @ts-expect-error deliberately wrong, which is the point
        status: 'ON_FIRE',
        reason: null,
      }),
    ).rejects.toThrow();
  });
});

describe('consumeAsrHealth', () => {
  it('delivers a report published after it started listening', async () => {
    // The group starts at `$`, which is deliberate: health is live state, and an api
    // restarting mid-incident replaying an old DOWN would tell the room its audio is
    // gone when it is not. So the listener has to exist before the report.
    const incidentId = '3f8a1c2e-0000-4000-8000-000000000011';
    const reader = createRedis();
    await ensureAsrHealthGroup(reader, 'test-health');

    let running = true;
    const seen: Array<{ incidentId: string; status: string }> = [];

    const consuming = (async () => {
      for await (const entry of consumeAsrHealth(reader, 'test-health', 'c1', 200, () => running)) {
        seen.push(entry.report);
        running = false;
      }
    })();

    await publishAsrHealth(redis, { incidentId, status: 'DOWN', reason: 'socket closed' });
    await consuming;
    await reader.quit();

    expect(seen[0]).toMatchObject({ incidentId, status: 'DOWN' });
  }, 20000);
});
