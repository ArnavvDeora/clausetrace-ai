import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import type { Pool } from 'pg';
import { createPool } from '../../src/db/pool.js';
import { runMigrations } from '../../src/db/migrate.js';
import { createOrg, createIncident, getIncident } from '../../src/db/incidents.js';
import { setIncidentState, currentState, stateHistory } from '../../src/db/state.js';

let pool: Pool;
let orgId: string;
let incidentId: string;

beforeAll(async () => {
  pool = createPool();
  await runMigrations(pool);
  orgId = await createOrg(pool, 'state-org');
});
afterAll(async () => {
  await pool.end();
});
beforeEach(async () => {
  incidentId = await createIncident(pool, { orgId, title: 'State', severity: 'SEV-2' });
});

describe('setIncidentState', () => {
  it('moves the incident to the new state', async () => {
    await setIncidentState(pool, incidentId, 'MITIGATING', 'priya');
    expect((await getIncident(pool, incidentId))?.state).toBe('MITIGATING');
  });

  it('reports the change, so the caller knows whether to broadcast', async () => {
    const result = await setIncidentState(pool, incidentId, 'INVESTIGATING', 'priya');
    expect(result).toMatchObject({ state: 'INVESTIGATING', actor: 'priya', changed: true });
  });

  it('records the actor and the time in the ledger', async () => {
    await setIncidentState(pool, incidentId, 'INVESTIGATING', 'priya');
    const history = await stateHistory(pool, incidentId);
    expect(history).toHaveLength(1);
    expect(history[0]).toMatchObject({ state: 'INVESTIGATING', actor: 'priya' });
  });

  it('accepts a null actor, because auth arrives in a later phase', async () => {
    const result = await setIncidentState(pool, incidentId, 'MONITORING', null);
    expect(result.actor).toBeNull();
  });

  it('writes nothing and reports no change when the state is already current', async () => {
    await setIncidentState(pool, incidentId, 'MITIGATING', 'priya');
    const again = await setIncidentState(pool, incidentId, 'MITIGATING', 'naman');

    expect(again.changed).toBe(false);
    // A duplicate broadcast would re-render every connected client for nothing.
    expect(await stateHistory(pool, incidentId)).toHaveLength(1);
  });

  it('keeps the earlier actor on a no-op, rather than claiming the repeat', async () => {
    await setIncidentState(pool, incidentId, 'MITIGATING', 'priya');
    expect((await setIncidentState(pool, incidentId, 'MITIGATING', 'naman')).actor).toBe('priya');
  });

  it('allows moving backwards, because incidents do', async () => {
    // The stepper's order is a narrative, not a constraint: a fix that does not hold
    // sends the room back to INVESTIGATING, and a commander who has to fight the UI
    // about it stops updating the state at all.
    await setIncidentState(pool, incidentId, 'MITIGATING', 'priya');
    const back = await setIncidentState(pool, incidentId, 'INVESTIGATING', 'priya');
    expect(back).toMatchObject({ state: 'INVESTIGATING', changed: true });
  });

  it('rejects an unknown incident rather than silently doing nothing', async () => {
    await expect(
      setIncidentState(pool, '00000000-0000-0000-0000-000000000000', 'MITIGATING', 'priya'),
    ).rejects.toThrow(/incident/i);
  });
});

describe('currentState', () => {
  it('reports DETECTED since creation for an incident that never transitioned', async () => {
    const incident = await getIncident(pool, incidentId);
    const state = await currentState(pool, incidentId);

    expect(state).toMatchObject({ state: 'DETECTED', actor: null });
    expect(state?.since).toBe(incident?.createdAt);
  });

  it('reports the ledger time once a transition exists', async () => {
    await setIncidentState(pool, incidentId, 'MITIGATING', 'priya');
    const history = await stateHistory(pool, incidentId);
    const state = await currentState(pool, incidentId);

    expect(state?.state).toBe('MITIGATING');
    expect(state?.since).toBe(history[0]?.at);
  });

  it('reports the most recent transition, not the first', async () => {
    await setIncidentState(pool, incidentId, 'INVESTIGATING', 'priya');
    await setIncidentState(pool, incidentId, 'MITIGATING', 'naman');
    expect(await currentState(pool, incidentId)).toMatchObject({
      state: 'MITIGATING',
      actor: 'naman',
    });
  });

  it('is null for an unknown incident', async () => {
    expect(await currentState(pool, '00000000-0000-0000-0000-000000000000')).toBeNull();
  });
});

describe('stateHistory', () => {
  it('returns transitions oldest first, which is how the mttr study reads them', async () => {
    await setIncidentState(pool, incidentId, 'INVESTIGATING', 'priya');
    await setIncidentState(pool, incidentId, 'MITIGATING', 'priya');
    await setIncidentState(pool, incidentId, 'RESOLVED', 'priya');

    expect((await stateHistory(pool, incidentId)).map((h) => h.state)).toEqual([
      'INVESTIGATING',
      'MITIGATING',
      'RESOLVED',
    ]);
  });

  it('is empty for an incident that never transitioned', async () => {
    expect(await stateHistory(pool, incidentId)).toEqual([]);
  });
});
