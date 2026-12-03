import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import request from 'supertest';
import type { Pool } from 'pg';
import { randomUUID } from 'node:crypto';
import { createPool } from '../src/db/pool.js';
import { runMigrations } from '../src/db/migrate.js';
import { createOrg } from '../src/db/meetings.js';
import { storeDocument } from '../src/db/documents.js';
import { createServer } from '../src/server.js';
import type { RecallClient } from '../src/integrations/recall.js';

// Only attaching is faked, so a failure can be placed after the meeting row exists.
const attachMode = vi.hoisted(() => ({ mode: 'real' as 'real' | 'not_found' | 'second_fails' | 'throws', calls: 0 }));
vi.mock('../src/db/meeting-documents.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../src/db/meeting-documents.js')>();
  return {
    ...real,
    attachDocument: async (...args: Parameters<typeof real.attachDocument>) => {
      attachMode.calls++;
      if (attachMode.mode === 'throws') throw new Error('db down');
      if (attachMode.mode === 'not_found') return 'not_found' as const;
      if (attachMode.mode === 'second_fails' && attachMode.calls === 2) return 'too_many' as const;
      return real.attachDocument(...args);
    },
  };
});

let pool: Pool;
let orgId: string;
const opened: string[] = [];
const reported: Array<[string, string[]]> = [];
const bots: string[] = [];

const doc = async () =>
  (
    await storeDocument(pool, {
      orgId,
      filename: `f-${randomUUID()}.md`,
      mime: 'text/markdown',
      bytes: 10,
      pages: null,
      contentHash: randomUUID(),
      passages: [{ text: 'Tokens last fifteen minutes.', locator: 'Tokens', embedding: new Float32Array(384).fill(0.01), entities: [] }],
    })
  ).document.id;

const recall: RecallClient = {
  async createBot(b) {
    bots.push(b.meetingUrl);
    return { id: `bot-${randomUUID()}` };
  },
  async leaveCall() {},
};
const app = () =>
  createServer({
    pool,
    platforms: { orgId, publicUrl: 'https://ct.example', recall },
    onDocumentsAttached: (m, ids) => void reported.push([m, ids]),
    onMeetingOpened: (id) => void opened.push(id),
  });
const titled = async (title: string) =>
  (await pool.query('select count(*)::int as n from meetings where org_id = $1 and title = $2', [orgId, title])).rows[0].n as number;

beforeAll(async () => {
  pool = createPool();
  await runMigrations(pool);
  orgId = await createOrg(pool, `mcr-${randomUUID()}`);
});
afterAll(async () => {
  await pool.query('delete from documents where org_id = $1', [orgId]);
  await pool.end();
});

describe('creating a meeting with documents that fail to attach', () => {
  it('discards the meeting, reports nothing and sends no bot when an attach is refused', async () => {
    attachMode.mode = 'not_found';
    const res = await request(app())
      .post('/api/meetings')
      .send({ orgId, title: 'Refused', meetingUrl: 'https://meet.google.com/abc-defg-hij', documentIds: [await doc()] });
    expect(res.status).toBe(400);
    expect(res.body).toEqual({ error: 'unknown_document' });
    expect(await titled('Refused')).toBe(0);
    expect(opened).toEqual([]);
    expect(reported).toEqual([]);
    expect(bots).toEqual([]);
  });

  it('discards the meeting when a later attach is refused, even though the first succeeded', async () => {
    attachMode.mode = 'second_fails';
    attachMode.calls = 0;
    const res = await request(app())
      .post('/api/meetings')
      .send({ orgId, title: 'Second fails', documentIds: [await doc(), await doc()] });
    expect(res.status).toBe(409);
    expect(await titled('Second fails')).toBe(0);
    expect(opened).toEqual([]);
    expect(reported).toEqual([]);
  });

  it('discards the meeting and answers 500 when the database fails mid-way', async () => {
    attachMode.mode = 'throws';
    const res = await request(app()).post('/api/meetings').send({ orgId, title: 'Db down', documentIds: [await doc()] });
    expect(res.status).toBe(500);
    expect(res.body).toEqual({ error: 'create_failed' });
    expect(await titled('Db down')).toBe(0);
    expect(opened).toEqual([]);
    expect(reported).toEqual([]);
  });

  it('never creates a bot for a document that is not the team’s', async () => {
    attachMode.mode = 'real';
    const other = await createOrg(pool, `mcr-other-${randomUUID()}`);
    const theirs = (
      await storeDocument(pool, {
        orgId: other,
        filename: 'theirs.md',
        mime: 'text/markdown',
        bytes: 1,
        pages: null,
        contentHash: randomUUID(),
        passages: [{ text: 'x', locator: '', embedding: new Float32Array(384).fill(0.01), entities: [] }],
      })
    ).document.id;
    const res = await request(app())
      .post('/api/meetings')
      .send({ orgId, title: 'Theirs', meetingUrl: 'https://meet.google.com/abc-defg-hij', documentIds: [theirs] });
    expect(res.status).toBe(400);
    expect(res.body).toEqual({ error: 'unknown_document' });
    expect(bots).toEqual([]);
    expect(await titled('Theirs')).toBe(0);
    await pool.query('delete from documents where org_id = $1', [other]);
  });

  it('still reports exactly the attached documents on success', async () => {
    attachMode.mode = 'real';
    const a = await doc();
    const res = await request(app()).post('/api/meetings').send({ orgId, title: 'Fine', documentIds: [a] });
    expect(res.status).toBe(201);
    expect(reported).toEqual([[res.body.id, [a]]]);
  });
});
