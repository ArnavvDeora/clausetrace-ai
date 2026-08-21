import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import type { Pool } from 'pg';
import { createPool } from '../../src/db/pool.js';
import { runMigrations } from '../../src/db/migrate.js';
import { createOrg, createIncident } from '../../src/db/incidents.js';
import { upsertEntities } from '../../src/db/entities.js';
import { insertSegment } from '../../src/db/segments.js';
import { setIncidentState } from '../../src/db/state.js';
import { incidentSnapshot } from '../../src/db/snapshot.js';

let pool: Pool;
let orgId: string;
let incidentId: string;

beforeAll(async () => {
  pool = createPool();
  await runMigrations(pool);
  orgId = await createOrg(pool, 'snapshot-org');
});
afterAll(async () => {
  await pool.end();
});
beforeEach(async () => {
  incidentId = await createIncident(pool, { orgId, title: 'Snapshot', severity: 'SEV-1' });
});

async function seedEntity(): Promise<void> {
  // The mention references a real segment row; without one the join drops it.
  await insertSegment(pool, {
    incidentId,
    externalId: 'seg-1',
    speaker: 'Priya',
    text: 'ERR_5011 again',
    isFinal: true,
    ts: '2026-08-09T14:32:10.000Z',
    seq: '300-0',
  });
  await upsertEntities(pool, incidentId, [
    {
      type: 'ERROR_CODE',
      canonicalValue: 'ERR_5011',
      rawValue: 'ERR_5011',
      confidence: 0.9,
      mentions: [{ segmentId: 'seg-1', charStart: 0, charEnd: 8 }],
    },
  ]);
}

describe('incidentSnapshot', () => {
  it('carries the current state as an incident:state event', async () => {
    await setIncidentState(pool, incidentId, 'MITIGATING', 'priya');
    const snapshot = await incidentSnapshot(pool, incidentId, null);

    expect(snapshot.state).toMatchObject({
      type: 'incident:state',
      incidentId,
      state: 'MITIGATING',
      actor: 'priya',
    });
  });

  it('reports DETECTED for an incident that never transitioned', async () => {
    expect((await incidentSnapshot(pool, incidentId, null)).state?.state).toBe('DETECTED');
  });

  it('carries every active entity with its mentions', async () => {
    await seedEntity();
    const snapshot = await incidentSnapshot(pool, incidentId, null);

    expect(snapshot.entities).toHaveLength(1);
    expect(snapshot.entities[0]).toMatchObject({
      type: 'entity:extracted',
      entityType: 'ERROR_CODE',
      value: 'ERR_5011',
    });
    expect(snapshot.entities[0]?.mentions).toEqual([
      { segmentId: 'seg-1', charStart: 0, charEnd: 8 },
    ]);
  });

  it('gives replayed events a seq that sorts below any live one', async () => {
    // The client tracks lastSeq as the maximum it has seen. A synthetic seq that
    // sorted above a real stream id would poison the next resync: the server would
    // find no segments after it and replay nothing, silently.
    await seedEntity();
    const snapshot = await incidentSnapshot(pool, incidentId, null);
    const live = `${Date.now()}-0`;

    expect(snapshot.state!.seq < live).toBe(true);
    expect(snapshot.entities[0]!.seq < live).toBe(true);
  });

  it('passes through the last match set when one is known', async () => {
    const matches = {
      type: 'match:historical' as const,
      incidentId,
      seq: '5-0',
      queryId: 'q-1',
      matches: [],
    };
    expect((await incidentSnapshot(pool, incidentId, matches)).matches).toBe(matches);
  });

  it('has no matches when none have been broadcast', async () => {
    // Match sets are not persisted, so an api restart loses them. The rail fills
    // again on the next query rather than showing stale context.
    expect((await incidentSnapshot(pool, incidentId, null)).matches).toBeNull();
  });

  it('is empty rather than throwing for an unknown incident', async () => {
    const snapshot = await incidentSnapshot(
      pool,
      '00000000-0000-0000-0000-000000000000',
      null,
    );
    expect(snapshot).toEqual({ state: null, entities: [], matches: null });
  });
});
