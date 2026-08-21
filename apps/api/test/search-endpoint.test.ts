import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import type { Pool } from 'pg';
import { createPool } from '../src/db/pool.js';
import { runMigrations } from '../src/db/migrate.js';
import { createServer } from '../src/server.js';
import { search } from '../src/retrieval/search.js';
import { seedTestCorpus, clearTestCorpus, fakeVector, DOCS } from './helpers/seed-corpus.js';

let pool: Pool;
let ids: Record<string, string>;

const embedder = { embed: async (text: string) => fakeVector(text) };

beforeAll(async () => {
  pool = createPool();
  await runMigrations(pool);
  await clearTestCorpus(pool, 'endpoint');
  ids = await seedTestCorpus(pool, 'endpoint');
});
afterAll(async () => {
  await clearTestCorpus(pool, 'endpoint');
  await pool.end();
});

function app() {
  return createServer({ pool, search: (req) => search({ pool, embedder }, req) });
}

describe('POST /api/search', () => {
  it('returns ranked matches', async () => {
    const res = await request(app())
      .post('/api/search')
      .send({
        situationText: DOCS[0].symptoms,
        entities: [{ type: 'ERROR_CODE', canonicalValue: 'ERR_9001' }],
        limit: 20,
      });

    expect(res.status).toBe(200);
    const match = res.body.matches.find((m: { docId: string }) => m.docId === ids.pool);
    expect(match).toBeDefined();
    expect(match.resolution).toBe(DOCS[0].resolution);
    expect(match.signals).toHaveProperty('entity');
  });

  it('accepts a request with no entities', async () => {
    const res = await request(app())
      .post('/api/search')
      .send({ situationText: 'certificate expired overnight', entities: [] });
    expect(res.status).toBe(200);
  });

  it('rejects a body with no situation text', async () => {
    const res = await request(app()).post('/api/search').send({ entities: [] });
    expect(res.status).toBe(400);
  });

  it('rejects an unknown entity type', async () => {
    const res = await request(app())
      .post('/api/search')
      .send({ situationText: 'x', entities: [{ type: 'NOT_A_TYPE', canonicalValue: 'y' }] });
    expect(res.status).toBe(400);
  });

  it('rejects a limit outside the allowed range', async () => {
    const res = await request(app())
      .post('/api/search')
      .send({ situationText: 'x', entities: [], limit: 500 });
    expect(res.status).toBe(400);
  });

  it('returns 501 when retrieval is not configured', async () => {
    const res = await request(createServer({ pool }))
      .post('/api/search')
      .send({ situationText: 'x', entities: [] });
    expect(res.status).toBe(501);
  });
});
