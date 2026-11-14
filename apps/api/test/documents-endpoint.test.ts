import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import type { Pool } from 'pg';
import { randomUUID } from 'node:crypto';
import { createPool } from '../src/db/pool.js';
import { runMigrations } from '../src/db/migrate.js';
import { createOrg } from '../src/db/meetings.js';
import { createServer } from '../src/server.js';
import { ingestDocument, MAX_BYTES } from '../src/documents/ingest.js';

let pool: Pool;
let orgId: string;
const embedder = { embed: async () => new Float32Array(384).fill(0.01) };
const text = (seed: string) =>
  `# Data policy\n\n## Retention\nApplication logs are retained for 90 days and then deleted for good. Backups follow the same rule and are purged within thirty days of that date. ${seed}\n`;

beforeAll(async () => {
  pool = createPool();
  await runMigrations(pool);
  orgId = await createOrg(pool, `documents-endpoint-${randomUUID()}`);
});
afterAll(async () => {
  await pool.query('delete from documents where org_id = $1', [orgId]);
  await pool.end();
});

const app = () =>
  createServer({
    pool,
    documents: { ingest: (org, filename, bytes) => ingestDocument({ pool, embedder }, { orgId: org, filename, bytes }) },
  });

describe('/api/documents', () => {
  it('uploads, lists and deletes a document', async () => {
    const body = text(randomUUID());
    const up = await request(app())
      .post(`/api/documents?name=data-policy.md&orgId=${orgId}`)
      .set('content-type', 'application/octet-stream')
      .send(Buffer.from(body));
    expect(up.status).toBe(201);
    expect(up.body.document).toMatchObject({ filename: 'data-policy.md', passages: 1 });

    const again = await request(app())
      .post(`/api/documents?name=data-policy.md&orgId=${orgId}`)
      .set('content-type', 'application/octet-stream')
      .send(Buffer.from(body));
    expect(again.status).toBe(200);
    expect(again.body.document.id).toBe(up.body.document.id);

    const list = await request(app()).get(`/api/documents?orgId=${orgId}`);
    expect(list.status).toBe(200);
    expect(list.body.map((d: { id: string }) => d.id)).toContain(up.body.document.id);

    const del = await request(app()).delete(`/api/documents/${up.body.document.id}?orgId=${orgId}`);
    expect(del.status).toBe(204);
    const gone = await request(app()).delete(`/api/documents/${up.body.document.id}?orgId=${orgId}`);
    expect(gone.status).toBe(404);
  });

  it('says why a file was refused', async () => {
    const res = await request(app())
      .post(`/api/documents?name=sheet.xlsx&orgId=${orgId}`)
      .set('content-type', 'application/octet-stream')
      .send(Buffer.from('x'));
    expect(res.status).toBe(415);
    expect(res.body).toEqual({ error: 'unsupported_type', message: expect.stringContaining('PDF') });
  });

  it('refuses a file over 10 MB with JSON, not an HTML error page', async () => {
    const res = await request(app())
      .post(`/api/documents?name=big.md&orgId=${orgId}`)
      .set('content-type', 'application/octet-stream')
      .send(Buffer.alloc(MAX_BYTES + 1024, 0x61));
    expect(res.status).toBe(413);
    expect(res.headers['content-type']).toMatch(/json/);
    expect(res.body).toMatchObject({ error: 'too_large' });
  });

  it('needs a file name and an org', async () => {
    expect((await request(app()).post(`/api/documents?orgId=${orgId}`).send(Buffer.from('x'))).status).toBe(400);
    expect((await request(app()).post('/api/documents?name=a.md').send(Buffer.from('x'))).status).toBe(400);
    expect((await request(app()).get('/api/documents')).status).toBe(400);
  });

  it('is 501 when ingestion is not wired', async () => {
    const res = await request(createServer({ pool }))
      .post(`/api/documents?name=a.md&orgId=${orgId}`)
      .send(Buffer.from('x'));
    expect(res.status).toBe(501);
  });

  it('allows DELETE from the browser', async () => {
    const res = await request(app()).options('/api/documents/x');
    expect(res.headers['access-control-allow-methods']).toContain('DELETE');
  });
});
