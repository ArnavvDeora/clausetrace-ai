import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import type { Pool } from 'pg';
import { createPool } from '../src/db/pool.js';
import { runMigrations } from '../src/db/migrate.js';
import { createServer } from '../src/server.js';

let pool: Pool;

beforeAll(async () => {
  pool = createPool();
  await runMigrations(pool);
});
afterAll(async () => {
  await pool.query("delete from study_sessions where participant like 'test-%'");
  await pool.end();
});

const start = async (over: Record<string, unknown> = {}) =>
  request(createServer({ pool }))
    .post('/api/study/sessions')
    .send({ participant: 'test-p1', condition: 'treatment', scenario: 'A', ...over });

describe('POST /api/study/sessions', () => {
  it('opens a session and returns its id', async () => {
    const res = await start();
    expect(res.status).toBe(201);
    expect(res.body.id).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('records session_started, so the clock starts in the log rather than a stopwatch', async () => {
    const res = await start();
    const { rows } = await pool.query('select kind from study_events where session_id = $1', [
      res.body.id,
    ]);
    expect(rows.map((r) => r.kind)).toEqual(['session_started']);
  });

  it('refuses a condition that is neither arm', async () => {
    expect((await start({ condition: 'whatever' })).status).toBe(400);
  });

  it('refuses a session with no participant', async () => {
    expect((await start({ participant: '' })).status).toBe(400);
  });
});

describe('POST /api/study/sessions/:id/events', () => {
  it('records an event against its session', async () => {
    const session = await start();
    const res = await request(createServer({ pool }))
      .post(`/api/study/sessions/${session.body.id}/events`)
      .send({ kind: 'match_opened', payload: 'https://example.test/pm/1' });

    expect(res.status).toBe(204);
    const { rows } = await pool.query(
      "select payload from study_events where session_id = $1 and kind = 'match_opened'",
      [session.body.id],
    );
    expect(rows[0].payload).toBe('https://example.test/pm/1');
  });

  it('refuses an event kind the analysis does not know about', async () => {
    // An unknown kind is a typo that would silently never be counted.
    const session = await start();
    const res = await request(createServer({ pool }))
      .post(`/api/study/sessions/${session.body.id}/events`)
      .send({ kind: 'clicked_something', payload: null });
    expect(res.status).toBe(400);
  });

  it('404s for a session that does not exist', async () => {
    const res = await request(createServer({ pool }))
      .post('/api/study/sessions/3f8a1c2e-0000-4000-8000-0000000000cc/events')
      .send({ kind: 'match_opened', payload: 'x' });
    expect(res.status).toBe(404);
  });
});

describe('POST /api/study/sessions/:id/finish', () => {
  it('closes the session with its confidence rating', async () => {
    const session = await start();
    const res = await request(createServer({ pool }))
      .post(`/api/study/sessions/${session.body.id}/finish`)
      .send({ confidence: 4, susScore: 72.5 });

    expect(res.status).toBe(204);
    const { rows } = await pool.query(
      'select confidence, sus_score, finished_at from study_sessions where id = $1',
      [session.body.id],
    );
    expect(rows[0].confidence).toBe(4);
    expect(Number(rows[0].sus_score)).toBe(72.5);
    expect(rows[0].finished_at).not.toBeNull();
  });

  it('refuses a confidence outside the scale it was asked on', async () => {
    const session = await start();
    const res = await request(createServer({ pool }))
      .post(`/api/study/sessions/${session.body.id}/finish`)
      .send({ confidence: 9 });
    expect(res.status).toBe(400);
  });
});
