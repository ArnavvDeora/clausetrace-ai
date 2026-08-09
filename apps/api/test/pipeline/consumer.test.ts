import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Pool } from 'pg';
import type { TranscriptSegmentEvent } from '@clausetrace/shared';
import {
  createRedis,
  streamKey,
  publishSegment,
  ensureGroup,
  type RedisClient,
} from '@clausetrace/bus';
import { createPool } from '../../src/db/pool.js';
import { runMigrations } from '../../src/db/migrate.js';
import { createOrg, createIncident } from '../../src/db/incidents.js';
import { readSegmentsAfter } from '../../src/db/segments.js';
import { startConsumer } from '../../src/pipeline/consumer.js';

let pool: Pool;
let redis: RedisClient;
let incidentId: string;

beforeAll(async () => {
  pool = createPool();
  redis = createRedis();
  await runMigrations(pool);
  const orgId = await createOrg(pool, 'consumer-org');
  incidentId = await createIncident(pool, { orgId, title: 'Consumer test', severity: 'SEV-2' });
  await redis.del(streamKey(incidentId));
});

afterAll(async () => {
  await pool.end();
  await redis.quit();
});

const seg = (externalId: string, isFinal: boolean) => ({
  incidentId,
  externalId,
  speaker: 'Priya',
  text: 'ERR_5011',
  isFinal,
  ts: '2026-08-09T14:32:10.000Z',
});

async function waitFor(fn: () => boolean, ms = 5000): Promise<void> {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (fn()) return;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error('timed out waiting for condition');
}

describe('startConsumer', () => {
  it('persists final segments, skips interim, and emits both', async () => {
    const events: TranscriptSegmentEvent[] = [];
    await ensureGroup(redis, incidentId, 'api');

    const handle = startConsumer({
      redis: createRedis(),
      pool,
      incidentId,
      group: 'api',
      consumer: 'test-1',
      onEvent: (e) => events.push(e),
    });

    await publishSegment(redis, seg('c1', false)); // interim
    await publishSegment(redis, seg('c1', true)); // final
    await publishSegment(redis, seg('c2', true));

    await waitFor(() => events.length === 3);
    handle.stop();
    await handle.done;

    expect(events.map((e) => e.segmentId)).toEqual(['c1', 'c1', 'c2']);
    expect(events.every((e) => /^\d+-\d+$/.test(e.seq))).toBe(true);

    const persisted = await readSegmentsAfter(pool, incidentId, null, 100);
    expect(persisted.map((r) => r.externalId).sort()).toEqual(['c1', 'c2']);
    expect(persisted.every((r) => r.isFinal)).toBe(true);
  });
});
