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
  orgId = await createOrg(pool, 'consent-org');
});
afterAll(async () => {
  await pool.end();
});

describe('POST /api/incidents/:id/consent', () => {
  it('persists the consent notice message id', async () => {
    const id = await createIncident(pool, { orgId, title: 'Consent', severity: 'SEV-2' });

    const res = await request(createServer({ pool }))
      .post(`/api/incidents/${id}/consent`)
      .send({ messageId: 'msg-77' });

    expect(res.status).toBe(204);
    const { rows } = await pool.query('select consent_message_id from incidents where id=$1', [id]);
    expect(rows[0].consent_message_id).toBe('msg-77');
  });

  it('returns 404 for an unknown incident', async () => {
    const res = await request(createServer({ pool }))
      .post('/api/incidents/3f8a1c2e-0000-4000-8000-0000000000ee/consent')
      .send({ messageId: 'msg-1' });

    expect(res.status).toBe(404);
  });

  it('rejects a body with no messageId', async () => {
    const id = await createIncident(pool, { orgId, title: 'Bad consent', severity: 'SEV-2' });

    const res = await request(createServer({ pool })).post(`/api/incidents/${id}/consent`).send({});

    expect(res.status).toBe(400);
  });
});
