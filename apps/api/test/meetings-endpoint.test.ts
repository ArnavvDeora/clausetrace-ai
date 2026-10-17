import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import type { Pool } from 'pg';
import { createPool } from '../src/db/pool.js';
import { runMigrations } from '../src/db/migrate.js';
import { createOrg, createMeeting } from '../src/db/meetings.js';
import { writeSummary } from '../src/db/memory.js';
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

describe('GET /api/meetings/:id/summary', () => {
  it('is 404 before the meeting has a summary', async () => {
    const id = await createMeeting(pool, { orgId, title: 'x', severity: 'SEV-3', type: 'planning' });
    expect((await request(createServer({ pool })).get(`/api/meetings/${id}/summary`)).status).toBe(404);
  });

  it('returns the summary once it is written', async () => {
    const id = await createMeeting(pool, { orgId, title: 'Auth planning', severity: 'SEV-3', type: 'planning' });
    await writeSummary(pool, {
      meetingId: id,
      orgId,
      title: 'Auth planning',
      playbook: 'planning',
      summary: 'The team chose Postgres for auth.',
      notes: {},
      generatedBy: 'llm',
      chunks: [],
      entities: [],
    });
    const res = await request(createServer({ pool })).get(`/api/meetings/${id}/summary`);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ playbook: 'planning', summary: 'The team chose Postgres for auth.' });
    await pool.query('delete from knowledge_docs where meeting_id = $1', [id]);
  });
});

describe('GET /api/meetings', () => {
  it('lists the org’s meetings', async () => {
    const id = await createMeeting(pool, { orgId, title: 'Listed', severity: 'SEV-3' });
    const res = await request(createServer({ pool })).get(`/api/meetings?orgId=${orgId}`);
    expect(res.status).toBe(200);
    expect(res.body.map((m: { id: string }) => m.id)).toContain(id);
  });

  it('refuses a malformed org', async () => {
    expect((await request(createServer({ pool })).get('/api/meetings?orgId=nope')).status).toBe(400);
  });
});
