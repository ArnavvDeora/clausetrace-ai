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

describe('startConsumer — redaction and enrichment', () => {
  it('persists the redacted text and broadcasts it, never the original', async () => {
    const events: TranscriptSegmentEvent[] = [];
    const group = 'redaction';
    await ensureGroup(redis, incidentId, group);

    const handle = startConsumer({
      redis: createRedis(),
      pool,
      incidentId,
      group,
      consumer: 'c1',
      prepare: (text) => ({
        text: text.replace(/AKIA[A-Z0-9]+/, '[REDACTED:AWS_KEY]'),
        redactions: [{ kind: 'AWS_KEY', count: 1 }],
      }),
      onEvent: (e) => events.push(e),
    });

    await publishSegment(redis, {
      ...seg('redacted-1', true),
      text: 'the key is AKIA1234567890ABCDEF ok',
    });
    await waitFor(() => events.length === 1);

    expect(events[0]?.text).not.toContain('AKIA');
    const persisted = await readSegmentsAfter(pool, incidentId, null, 50);
    const stored = persisted.find((p) => p.externalId === 'redacted-1');
    expect(stored?.text).not.toContain('AKIA');
    expect(stored?.text).toContain('[REDACTED:AWS_KEY]');

    handle.stop();
    await handle.done;
  }, 20000);

  it('reports the redaction so it can be logged', async () => {
    const logged: Array<{ kind: string; count: number }> = [];
    const group = 'redaction-log';
    await ensureGroup(redis, incidentId, group);

    const handle = startConsumer({
      redis: createRedis(),
      pool,
      incidentId,
      group,
      consumer: 'c1',
      prepare: () => ({ text: 'clean', redactions: [{ kind: 'AWS_KEY', count: 1 }] }),
      onEvent: () => undefined,
      onRedactions: async (_id, redactions) => {
        logged.push(...redactions);
      },
    });

    await publishSegment(redis, { ...seg('redacted-2', true), text: 'AKIA1234567890ABCDEF' });
    await waitFor(() => logged.length === 1);

    expect(logged).toEqual([{ kind: 'AWS_KEY', count: 1 }]);
    handle.stop();
    await handle.done;
  }, 20000);

  it('enriches after the segment is broadcast, not before', async () => {
    // Order matters: the transcript is what the room is watching, and entity
    // extraction must never sit in front of it.
    const order: string[] = [];
    const group = 'enrich-order';
    await ensureGroup(redis, incidentId, group);

    const handle = startConsumer({
      redis: createRedis(),
      pool,
      incidentId,
      group,
      consumer: 'c1',
      onEvent: () => order.push('broadcast'),
      enrich: async () => {
        order.push('enrich');
      },
    });

    await publishSegment(redis, seg('order-1', true));
    await waitFor(() => order.length === 2);

    expect(order).toEqual(['broadcast', 'enrich']);
    handle.stop();
    await handle.done;
  }, 20000);

  it('broadcasts the next segment while enrichment is still running', async () => {
    // The bug this guards: enrichment awaited inline meant one slow extraction held
    // up every following segment's transcript. Without this test the fix could
    // regress in a refactor with nothing to catch it.
    const broadcast: string[] = [];
    const group = 'enrich-nonblocking';
    await ensureGroup(redis, incidentId, group);

    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });

    const handle = startConsumer({
      redis: createRedis(),
      pool,
      incidentId,
      group,
      consumer: 'c1',
      onEvent: (event) => broadcast.push(event.segmentId),
      enrich: () => held,
    });

    await publishSegment(redis, seg('block-1', true));
    await publishSegment(redis, seg('block-2', true));
    await waitFor(() => broadcast.length === 2);

    expect(broadcast).toEqual(['block-1', 'block-2']);

    release();
    handle.stop();
    await handle.done;
  }, 20000);
});
