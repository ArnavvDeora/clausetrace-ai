import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import type { Pool } from 'pg';
import { createPool } from '../src/db/pool.js';
import { runMigrations } from '../src/db/migrate.js';
import { createOrg } from '../src/db/meetings.js';
import { createServer } from '../src/server.js';

let pool: Pool;
let orgId: string;

beforeAll(async () => {
  pool = createPool();
  await runMigrations(pool);
  orgId = await createOrg(pool, 'meetings-endpoint-org');
});
afterAll(async () => {
  await pool.end();
});

describe('POST /api/meetings', () => {
  it('opens a meeting of the type it was given', async () => {
    const app = createServer({ pool });
    const created = await request(app)
      .post('/api/meetings')
      .send({ orgId, title: 'Monday standup', type: 'standup' });
    expect(created.status).toBe(201);

    const read = await request(app).get(`/api/meetings/${created.body.id}`);
    expect(read.body.type).toBe('standup');
    expect(read.body.typeSource).toBe('user');
  });

  it('leaves the type to the classifier when none is given', async () => {
    const app = createServer({ pool });
    const created = await request(app).post('/api/meetings').send({ orgId, title: 'Untitled' });
    const read = await request(app).get(`/api/meetings/${created.body.id}`);
    expect(read.body.type).toBe('brainstorm');
    expect(read.body.typeSource).toBe('ai');
  });

  it('refuses a type no playbook declares', async () => {
    const res = await request(createServer({ pool }))
      .post('/api/meetings')
      .send({ orgId, title: 'Retro', type: 'retro' });
    expect(res.status).toBe(400);
    expect(res.body).toEqual({ error: 'invalid_body' });
  });
});

describe('PATCH /api/meetings/:id/type', () => {
  it('records a person’s choice and tells the room', async () => {
    const seen: Array<[string, string]> = [];
    const app = createServer({ pool, onMeetingTypeChanged: (id, t) => seen.push([id, t]) });
    const { body } = await request(app).post('/api/meetings').send({ orgId, title: 'x' });
    const res = await request(app).patch(`/api/meetings/${body.id}/type`).send({ type: 'planning' });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ id: body.id, type: 'planning', typeSource: 'user' });
    expect(seen).toEqual([[body.id, 'planning']]);
  });

  it('refuses a type no playbook declares', async () => {
    const app = createServer({ pool });
    const { body } = await request(app).post('/api/meetings').send({ orgId, title: 'x' });
    const res = await request(app).patch(`/api/meetings/${body.id}/type`).send({ type: 'retro' });
    expect(res.status).toBe(400);
  });

  it('is 404 for a meeting that does not exist', async () => {
    const res = await request(createServer({ pool }))
      .patch('/api/meetings/3f8a1c2e-0000-4000-8000-0000000000ee/type')
      .send({ type: 'planning' });
    expect(res.status).toBe(404);
  });

  it('lets a browser on another origin send it', async () => {
    const res = await request(createServer({ pool, corsOrigin: 'https://dash.example' }))
      .options('/api/meetings/abc/type')
      .set('origin', 'https://dash.example')
      .set('access-control-request-method', 'PATCH');
    expect(res.headers['access-control-allow-methods']).toContain('PATCH');
  });
});
