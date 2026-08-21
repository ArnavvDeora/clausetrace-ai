import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import {
  createRedis,
  POSTMORTEM_STREAM,
  publishClosure,
  ensureClosureGroup,
  ackClosure,
  consumeClosure,
  type RedisClient,
} from '../src/index.js';

let redis: RedisClient;

beforeAll(async () => {
  redis = createRedis();
  await redis.del(POSTMORTEM_STREAM);
});
afterAll(async () => {
  await redis.quit();
});

async function firstJob(group: string): Promise<{ seq: string; job: { incidentId: string } }> {
  for await (const entry of consumeClosure(redis, group, 'c1', 200)) return entry;
  throw new Error('no entry');
}

describe('the closure job stream', () => {
  it('delivers a published job', async () => {
    await ensureClosureGroup(redis, 'g1');
    await publishClosure(redis, { incidentId: '3f8a1c2e-0000-4000-8000-000000000090' });

    const entry = await firstJob('g1');

    expect(entry.job.incidentId).toBe('3f8a1c2e-0000-4000-8000-000000000090');
    await ackClosure(redis, 'g1', entry.seq);
  }, 20000);

  it('leaves an unacked job pending, which is what makes the guarantee hold', async () => {
    await ensureClosureGroup(redis, 'g2');
    await publishClosure(redis, { incidentId: '3f8a1c2e-0000-4000-8000-000000000091' });

    const first = await firstJob('g2');
    // Deliberately not acked yet: simulating a process that died mid-generation.
    const pending = await redis.xpending(POSTMORTEM_STREAM, 'g2');

    expect(first.job.incidentId).toBe('3f8a1c2e-0000-4000-8000-000000000091');
    expect(Number((pending as unknown[])[0])).toBeGreaterThan(0);
    await ackClosure(redis, 'g2', first.seq);
  }, 20000);

  it('drops a malformed payload rather than stopping the consumer', async () => {
    await ensureClosureGroup(redis, 'g3');
    await redis.xadd(POSTMORTEM_STREAM, '*', 'payload', '{"nope":true}');
    await publishClosure(redis, { incidentId: '3f8a1c2e-0000-4000-8000-000000000092' });

    const entry = await firstJob('g3');

    expect(entry.job.incidentId).toBe('3f8a1c2e-0000-4000-8000-000000000092');
    await ackClosure(redis, 'g3', entry.seq);
  }, 20000);

  it('creating a group twice is not an error', async () => {
    await ensureClosureGroup(redis, 'g4');
    await expect(ensureClosureGroup(redis, 'g4')).resolves.toBeUndefined();
  });

  it('rejects a job with no incident id at publish time', async () => {
    await expect(publishClosure(redis, { incidentId: '' })).rejects.toThrow();
  });
});
