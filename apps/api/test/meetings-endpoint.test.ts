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
