import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import type { Pool } from 'pg';
import { createPool } from '../src/db/pool.js';
import { runMigrations } from '../src/db/migrate.js';
import { createOrg, createMeeting } from '../src/db/meetings.js';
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

describe('POST /api/meetings/:id/close', () => {
  it('closes an open meeting', async () => {
    const id = await createMeeting(pool, { orgId, title: 'Endpoint close', severity: 'SEV-1' });
    const res = await request(createServer({ pool })).post(`/api/meetings/${id}/close`);
    expect(res.status).toBe(200);
    expect(res.body.state).toBe('RESOLVED');
    expect(typeof res.body.mttrSeconds).toBe('number');
  });

  it('returns 409 when closing twice', async () => {
    const id = await createMeeting(pool, { orgId, title: 'Double close', severity: 'SEV-1' });
    const app = createServer({ pool });
    await request(app).post(`/api/meetings/${id}/close`);
    const res = await request(app).post(`/api/meetings/${id}/close`);
    expect(res.status).toBe(409);
    expect(res.body).toEqual({ error: 'already_closed' });
  });

  it('returns 404 for an unknown meeting', async () => {
    const res = await request(createServer({ pool })).post(
      '/api/meetings/3f8a1c2e-0000-4000-8000-0000000000dd/close',
    );
    expect(res.status).toBe(404);
  });

  it('notifies onMeetingClosed with the meeting channel', async () => {
    const id = await createMeeting(pool, {
      orgId,
      title: 'Notify close',
      severity: 'SEV-1',
      channelId: 'chan-9',
    });
    const seen: Array<[string, string | null]> = [];
    const app = createServer({ pool, onMeetingClosed: (i, c) => seen.push([i, c]) });
    await request(app).post(`/api/meetings/${id}/close`);
    expect(seen).toEqual([[id, 'chan-9']]);
  });

  it('notifies onMeetingOpened when a meeting is created with a channel', async () => {
    const seen: Array<[string, string | null]> = [];
    const app = createServer({ pool, onMeetingOpened: (i, c) => seen.push([i, c]) });
    const res = await request(app)
      .post('/api/meetings')
      .send({ orgId, title: 'With chan', severity: 'SEV-2', channelId: 'chan-7' });
    expect(res.status).toBe(201);
    expect(seen).toEqual([[res.body.id, 'chan-7']]);
  });
});
