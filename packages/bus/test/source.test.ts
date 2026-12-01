import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import {
  createRedis,
  publishSourceStatus,
  consumeSourceStatus,
  ensureSourceStatusGroup,
  SOURCE_STATUS_STREAM,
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
  await redis.del(SOURCE_STATUS_STREAM);
});

describe('source status', () => {
  it('carries ENDED and RESUMED from the worker to the api, in order', async () => {
    await ensureSourceStatusGroup(redis, 'test-src');
    await publishSourceStatus(redis, { meetingId: 'm1', status: 'ENDED', reason: 'recall socket closed' });
    await publishSourceStatus(redis, { meetingId: 'm1', status: 'RESUMED', reason: null });
    const got: string[] = [];
    let n = 0;
    for await (const e of consumeSourceStatus(redis, 'test-src', 'c1', 100, () => n++ < 3)) {
      got.push(e.report.status);
    }
    expect(got).toEqual(['ENDED', 'RESUMED']);
  });

  it('refuses a payload that is not a source status', async () => {
    // @ts-expect-error deliberately wrong
    await expect(publishSourceStatus(redis, { meetingId: 'm1', status: 'GONE', reason: null })).rejects.toThrow();
  });
});
