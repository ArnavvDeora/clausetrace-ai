import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import type { Pool } from 'pg';
import { randomUUID } from 'node:crypto';
import { createPool } from '../src/db/pool.js';
import { runMigrations } from '../src/db/migrate.js';
import { createMeeting, createOrg } from '../src/db/meetings.js';
import { storeDocument } from '../src/db/documents.js';
import { createServer } from '../src/server.js';

let pool: Pool;
let orgId: string;
let otherOrg: string;
const attached: Array<[string, string[]]> = [];
const opened: string[] = [];

const doc = async (org = orgId, kind: 'design' | 'other' = 'other') =>
  (
    await storeDocument(pool, {
      orgId: org,
      filename: `f-${randomUUID()}.md`,
      mime: 'text/markdown',
      bytes: 10,
      pages: null,
      contentHash: randomUUID(),
      kind,
      passages: [{ text: 'Tokens last fifteen minutes.', locator: 'Tokens', embedding: new Float32Array(384).fill(0.01), entities: [] }],
    })
  ).document.id;

const app = () =>
  createServer({
    pool,
    onDocumentsAttached: (m, ids) => void attached.push([m, ids]),
    onMeetingOpened: (id) => void opened.push(id),
  });

beforeAll(async () => {
  pool = createPool();
  await runMigrations(pool);
  orgId = await createOrg(pool, `mde-${randomUUID()}`);
  otherOrg = await createOrg(pool, `mde-other-${randomUUID()}`);
});
afterAll(async () => {
  await pool.query('delete from documents where org_id = any($1::uuid[])', [[orgId, otherOrg]]);
  await pool.end();
});

describe('/api/meetings/:id/documents', () => {
  it('attaches, lists, tells the summarizer, and detaches', async () => {
    const meeting = await createMeeting(pool, { orgId, title: 'Live', severity: 'SEV-3' });
    const id = await doc(orgId, 'design');
    const first = await request(app()).post(`/api/meetings/${meeting}/documents`).send({ documentId: id });
    expect(first.status).toBe(201);
    expect(first.body.documents).toHaveLength(1);
    expect(first.body.documents[0]).toMatchObject({ id, kind: 'design' });
    expect(attached).toContainEqual([meeting, [id]]);

    const again = await request(app()).post(`/api/meetings/${meeting}/documents`).send({ documentId: id });
    expect(again.status).toBe(200);

    const list = await request(app()).get(`/api/meetings/${meeting}/documents`);
    expect(list.body.map((d: { id: string }) => d.id)).toEqual([id]);

    await request(app()).delete(`/api/meetings/${meeting}/documents/${id}`).expect(204);
    await request(app()).delete(`/api/meetings/${meeting}/documents/${id}`).expect(404);
  });

  it('refuses another team’s document as not found, and a bad body as 400', async () => {
    const meeting = await createMeeting(pool, { orgId, title: 'Strict', severity: 'SEV-3' });
    const theirs = await doc(otherOrg);
    await request(app()).post(`/api/meetings/${meeting}/documents`).send({ documentId: theirs }).expect(404);
    await request(app()).post(`/api/meetings/${meeting}/documents`).send({ documentId: 'nope' }).expect(400);
  });

  it('answers a malformed id with 400, never a 500, on every route', async () => {
    const meeting = await createMeeting(pool, { orgId, title: 'Ids', severity: 'SEV-3' });
    const real = await doc();
    await request(app()).get('/api/meetings/not-a-uuid/documents').expect(400);
    await request(app()).post('/api/meetings/not-a-uuid/documents').send({ documentId: real }).expect(400);
    await request(app()).delete(`/api/meetings/${meeting}/documents/not-a-uuid`).expect(400);
    await request(app()).delete(`/api/meetings/not-a-uuid/documents/${real}`).expect(400);
    await request(app()).patch('/api/documents/not-a-uuid').send({ kind: 'plan' }).expect(400);
  });

  it('stops at ten with a 409', async () => {
    const meeting = await createMeeting(pool, { orgId, title: 'Full', severity: 'SEV-3' });
    for (let i = 0; i < 10; i++) {
      await request(app()).post(`/api/meetings/${meeting}/documents`).send({ documentId: await doc() }).expect(201);
    }
    const res = await request(app()).post(`/api/meetings/${meeting}/documents`).send({ documentId: await doc() });
    expect(res.status).toBe(409);
    expect(res.body.error).toBe('too_many_documents');
  }, 30_000);
});

describe('POST /api/meetings with documentIds', () => {
  it('attaches the documents before the meeting is announced', async () => {
    const a = await doc();
    const b = await doc();
    const res = await request(app()).post('/api/meetings').send({ orgId, title: 'With docs', documentIds: [a, b, a] });
    expect(res.status).toBe(201);
    const list = await request(app()).get(`/api/meetings/${res.body.id}/documents`);
    expect(list.body.map((d: { id: string }) => d.id).sort()).toEqual([a, b].sort());
    expect(opened).toContain(res.body.id);
    expect(attached).toContainEqual([res.body.id, [a, b]]);
  });

  it('creates nothing when a document is not the team’s', async () => {
    const theirs = await doc(otherOrg);
    const before = opened.length;
    const res = await request(app()).post('/api/meetings').send({ orgId, title: 'Bad docs', documentIds: [theirs] });
    expect(res.status).toBe(400);
    expect(res.body).toEqual({ error: 'unknown_document' });
    expect(opened.length).toBe(before);
    const n = await pool.query('select count(*)::int as n from meetings where org_id = $1 and title = $2', [orgId, 'Bad docs']);
    expect(n.rows[0].n).toBe(0);
  });

  it('refuses a malformed id or more than ten as 400', async () => {
    await request(app()).post('/api/meetings').send({ orgId, title: 'x', documentIds: ['nope'] }).expect(400);
    const eleven = Array.from({ length: 11 }, () => randomUUID());
    await request(app()).post('/api/meetings').send({ orgId, title: 'x', documentIds: eleven }).expect(400);
  });
});

describe('document kind over HTTP', () => {
  it('sets a kind on upload and changes it later', async () => {
    const ingestApp = createServer({
      pool,
      documents: {
        ingest: async (org, filename, _bytes, kind) =>
          storeDocument(pool, {
            orgId: org,
            filename,
            mime: 'text/markdown',
            bytes: 5,
            pages: null,
            contentHash: randomUUID(),
            ...(kind ? { kind } : {}),
            passages: [],
          }),
      },
    });
    const up = await request(ingestApp)
      .post(`/api/documents?name=runbook.md&orgId=${orgId}&kind=runbook`)
      .set('content-type', 'application/octet-stream')
      .send(Buffer.from('hello'));
    expect(up.status).toBe(201);
    expect(up.body.document.kind).toBe('runbook');

    await request(ingestApp)
      .post(`/api/documents?name=x.md&orgId=${orgId}&kind=poem`)
      .set('content-type', 'application/octet-stream')
      .send(Buffer.from('hello'))
      .expect(400, { error: 'invalid_kind' });

    const patched = await request(ingestApp).patch(`/api/documents/${up.body.document.id}?orgId=${orgId}`).send({ kind: 'incident' });
    expect(patched.status).toBe(200);
    expect(patched.body.document.kind).toBe('incident');
    await request(ingestApp).patch(`/api/documents/${up.body.document.id}?orgId=${otherOrg}`).send({ kind: 'plan' }).expect(404);
  });
});
