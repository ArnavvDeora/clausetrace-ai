import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import type { Pool } from 'pg';
import { createPool } from '../src/db/pool.js';
import { runMigrations } from '../src/db/migrate.js';
import { createOrg, createMeeting } from '../src/db/meetings.js';
import { createServer } from '../src/server.js';
import { saveNotes, saveOutcomes } from '../src/db/notes.js';
import { openActionItems } from '../src/db/actions.js';

let pool: Pool;
let orgId: string;

beforeAll(async () => {
  pool = createPool();
  await runMigrations(pool);
  orgId = await createOrg(pool, 'ask-endpoint-org');
});
afterAll(async () => {
  await pool.end();
});

const noAnswer = async () => ({ answer: '', citations: [], answeredBy: 'llm' as const });

describe('POST /api/ask', () => {
  it('answers through the wired engine, scoped to the asking meeting’s org', async () => {
    const meetingId = await createMeeting(pool, {
      orgId,
      title: 'Now',
      severity: 'SEV-3',
      type: 'planning',
    });
    const seen: unknown[] = [];
    const app = createServer({
      pool,
      ask: async (q) => {
        seen.push(q);
        return { answer: 'Redis [1].', citations: [], answeredBy: 'llm' as const };
      },
    });
    const res = await request(app)
      .post('/api/ask')
      .send({ orgId: '3f8a1c2e-0000-4000-8000-0000000000aa', question: 'where?', meetingId });
    expect(res.status).toBe(200);
    expect(res.body.answer).toBe('Redis [1].');
    // The meeting's org wins over the body's, as the token would.
    expect(seen).toEqual([{ orgId, question: 'where?', excludeMeetingId: meetingId }]);
  });

  it('refuses an empty question', async () => {
    const res = await request(createServer({ pool, ask: noAnswer }))
      .post('/api/ask')
      .send({ orgId, question: '  ' });
    expect(res.status).toBe(400);
  });

  it('is 501 when no engine is wired', async () => {
    const res = await request(createServer({ pool })).post('/api/ask').send({ orgId, question: 'q' });
    expect(res.status).toBe(501);
  });
});

describe('action items endpoints', () => {
  it('lists the org’s open items', async () => {
    const meetingId = await createMeeting(pool, { orgId, title: 'Standup', severity: 'SEV-3', type: 'standup' });
    await saveNotes(pool, meetingId, 1, {
      action_items: [{ text: 'Ship the fix', segmentIds: ['s1'], owner: 'Priya' }],
    });
    await saveOutcomes(pool, meetingId);
    const res = await request(createServer({ pool })).get(`/api/action-items?orgId=${orgId}`);
    expect(res.status).toBe(200);
    expect(res.body.map((i: { text: string }) => i.text)).toContain('Ship the fix');
  });

  it('refuses a missing or malformed org', async () => {
    expect((await request(createServer({ pool })).get('/api/action-items')).status).toBe(400);
    expect((await request(createServer({ pool })).get('/api/action-items?orgId=nope')).status).toBe(400);
  });

  it('marks an item done', async () => {
    const [item] = await openActionItems(pool, orgId);
    const res = await request(createServer({ pool }))
      .patch(`/api/action-items/${item!.id}`)
      .send({ status: 'done' });
    expect(res.status).toBe(204);
    expect((await openActionItems(pool, orgId)).map((i) => i.id)).not.toContain(item!.id);
  });

  it('is 404 for an item that does not exist', async () => {
    const res = await request(createServer({ pool }))
      .patch('/api/action-items/3f8a1c2e-0000-4000-8000-0000000000ff')
      .send({ status: 'done' });
    expect(res.status).toBe(404);
  });
});
