import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import type { Pool } from 'pg';
import { createPool } from '../src/db/pool.js';
import { runMigrations } from '../src/db/migrate.js';
import { createOrg, createMeeting } from '../src/db/meetings.js';
import { createServer } from '../src/server.js';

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
