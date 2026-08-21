import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import type { Pool } from 'pg';
import { createPool } from '../src/db/pool.js';
import { runMigrations } from '../src/db/migrate.js';
import { createOrg, createIncident } from '../src/db/incidents.js';
import { writeClosure } from '../src/db/postmortems.js';
import { createServer } from '../src/server.js';

let pool: Pool;
let orgId: string;

const postmortem = {
  summary: 'Checkout failed for eleven minutes',
  symptoms: 'ERR_5011 on every checkout call',
  rootCause: 'The connection pool was exhausted after a deploy raised concurrency',
  resolution: 'Rolled the deploy back and raised the pool ceiling',
  timeline: [{ ts: '2026-08-09T14:32:00.000Z', text: 'first alert' }],
  actionItems: ['Alert on pool saturation'],
  affectedServices: ['payment-svc'],
};

async function seedClosed(): Promise<string> {
  const incidentId = await createIncident(pool, {
    orgId,
    title: 'Checkout failures',
    severity: 'SEV-1',
  });
  await writeClosure(pool, {
    incidentId,
    orgId,
    title: 'Checkout failures',
    postmortem,
    generatedBy: 'template_fallback',
    chunks: [],
    entities: [],
  });
  return incidentId;
}

beforeAll(async () => {
  pool = createPool();
  await runMigrations(pool);
  orgId = await createOrg(pool, 'postmortem-endpoint-org');
});
afterAll(async () => {
  await pool.end();
});

describe('GET /api/incidents/:id/postmortem', () => {
  it('returns the document for a closed incident', async () => {
    const id = await seedClosed();
    const res = await request(createServer({ pool })).get(`/api/incidents/${id}/postmortem`);

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      summary: postmortem.summary,
      symptoms: postmortem.symptoms,
      rootCause: postmortem.rootCause,
      resolution: postmortem.resolution,
    });
  });

  it('carries the timeline and the action items', async () => {
    const id = await seedClosed();
    const res = await request(createServer({ pool })).get(`/api/incidents/${id}/postmortem`);

    expect(res.body.timeline).toEqual(postmortem.timeline);
    expect(res.body.actionItems).toEqual(postmortem.actionItems);
    expect(res.body.affectedServices).toEqual(postmortem.affectedServices);
  });

  it('says how the document was generated', async () => {
    // A reader who cannot tell a model's summary from a mechanical one has no way to
    // weigh it, and §5.5 argues for the fallback precisely because it is honest.
    const id = await seedClosed();
    const res = await request(createServer({ pool })).get(`/api/incidents/${id}/postmortem`);

    expect(res.body.generatedBy).toBe('template_fallback');
    expect(typeof res.body.generatedAt).toBe('string');
  });

  it('returns 404 for an incident that has not been closed', async () => {
    const id = await createIncident(pool, { orgId, title: 'Still open', severity: 'SEV-3' });
    const res = await request(createServer({ pool })).get(`/api/incidents/${id}/postmortem`);

    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: 'not_found' });
  });

  it('returns 404 for an unknown incident', async () => {
    const res = await request(createServer({ pool })).get(
      '/api/incidents/3f8a1c2e-0000-4000-8000-0000000000ee/postmortem',
    );
    expect(res.status).toBe(404);
  });

  it('rejects an id that is not a uuid rather than asking postgres', async () => {
    // Postgres raises 22P02 on a malformed uuid, which would surface as a 500 and
    // read as an outage rather than a bad request.
    const res = await request(createServer({ pool })).get('/api/incidents/nope/postmortem');
    expect(res.status).toBe(400);
  });
});
