import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import type { Pool } from 'pg';
import { createPool } from '../src/db/pool.js';
import { runMigrations } from '../src/db/migrate.js';
import { createOrg, createIncident } from '../src/db/incidents.js';
import { createServer } from '../src/server.js';

let pool: Pool;
let orgId: string;

beforeAll(async () => {
  pool = createPool();
  await runMigrations(pool);
  orgId = await createOrg(pool, 'close-org');
});
afterAll(async () => {
  await pool.end();
});

describe('POST /api/incidents/:id/close', () => {
  it('closes an open incident', async () => {
    const id = await createIncident(pool, { orgId, title: 'Endpoint close', severity: 'SEV-1' });
    const res = await request(createServer({ pool })).post(`/api/incidents/${id}/close`);
    expect(res.status).toBe(200);
    expect(res.body.state).toBe('RESOLVED');
    expect(typeof res.body.mttrSeconds).toBe('number');
  });

  it('returns 409 when closing twice', async () => {
    const id = await createIncident(pool, { orgId, title: 'Double close', severity: 'SEV-1' });
    const app = createServer({ pool });
    await request(app).post(`/api/incidents/${id}/close`);
    const res = await request(app).post(`/api/incidents/${id}/close`);
    expect(res.status).toBe(409);
    expect(res.body).toEqual({ error: 'already_closed' });
  });

  it('returns 404 for an unknown incident', async () => {
    const res = await request(createServer({ pool })).post(
      '/api/incidents/3f8a1c2e-0000-4000-8000-0000000000dd/close',
    );
    expect(res.status).toBe(404);
  });

  it('notifies onIncidentClosed with the incident channel', async () => {
    const id = await createIncident(pool, {
      orgId,
      title: 'Notify close',
      severity: 'SEV-1',
      channelId: 'chan-9',
    });
    const seen: Array<[string, string | null]> = [];
    const app = createServer({ pool, onIncidentClosed: (i, c) => seen.push([i, c]) });
    await request(app).post(`/api/incidents/${id}/close`);
    expect(seen).toEqual([[id, 'chan-9']]);
  });

  it('notifies onIncidentOpened when an incident is created with a channel', async () => {
    const seen: Array<[string, string | null]> = [];
    const app = createServer({ pool, onIncidentOpened: (i, c) => seen.push([i, c]) });
    const res = await request(app)
      .post('/api/incidents')
      .send({ orgId, title: 'With chan', severity: 'SEV-2', channelId: 'chan-7' });
    expect(res.status).toBe(201);
    expect(seen).toEqual([[res.body.id, 'chan-7']]);
  });
});
