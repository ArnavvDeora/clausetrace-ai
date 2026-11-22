// apps/api/test/analytics-endpoint.test.ts
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import type { Pool } from 'pg';
import { randomUUID } from 'node:crypto';
import { createPool } from '../src/db/pool.js';
import { runMigrations } from '../src/db/migrate.js';
import { createOrg, createMeeting } from '../src/db/meetings.js';
import { signJwt } from '../src/auth/jwt.js';
import { createServer } from '../src/server.js';

const SECRET = 'a-test-secret-that-is-long-enough';

let pool: Pool;
let orgId: string;
let otherOrgId: string;
let meetingId: string;

beforeAll(async () => {
  pool = createPool();
  await runMigrations(pool);
  orgId = await createOrg(pool, `analytics-endpoint-${randomUUID()}`);
  otherOrgId = await createOrg(pool, `analytics-endpoint-other-${randomUUID()}`);
  meetingId = await createMeeting(pool, { orgId, title: 'Sprint review', severity: 'SEV-3', type: 'planning' });
});
afterAll(async () => {
  await pool.end();
});

describe('GET /api/analytics', () => {
  it('summarises the team’s stored meetings over the default 30 days', async () => {
    const res = await request(createServer({ pool })).get(`/api/analytics?orgId=${orgId}`);
    expect(res.status).toBe(200);
    expect(res.body.days).toBe(30);
    expect(res.body.totals.meetings).toBeGreaterThanOrEqual(1);
  });

  it('reads the token’s team, never the one named in the query', async () => {
    // A link holder from another team names this team in ?orgId= and must see nothing of it.
    const token = signJwt({ org: otherOrgId, sub: 'priya' }, SECRET, 3600);
    const res = await request(createServer({ pool, authSecret: SECRET }))
      .get(`/api/analytics?orgId=${orgId}`)
      .set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(200);
    expect(res.body.totals.meetings).toBe(0);
  });

  it('honours a shorter window', async () => {
    const res = await request(createServer({ pool })).get(`/api/analytics?orgId=${orgId}&days=7`);
    expect(res.status).toBe(200);
    expect(res.body.days).toBe(7);
  });

  it('answers 400 when no org is given', async () => {
    const res = await request(createServer({ pool })).get('/api/analytics');
    expect(res.status).toBe(400);
    expect(res.body).toEqual({ error: 'invalid_org' });
  });
});

describe('GET /api/meetings/:id/analytics', () => {
  it('summarises one meeting', async () => {
    const res = await request(createServer({ pool })).get(`/api/meetings/${meetingId}/analytics`);
    expect(res.status).toBe(200);
    expect(res.body.meetingId).toBe(meetingId);
  });

  it('answers 404 for an unknown meeting', async () => {
    const res = await request(createServer({ pool })).get(`/api/meetings/${randomUUID()}/analytics`);
    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: 'not_found' });
  });

  it('answers 404 for a malformed id rather than a database error', async () => {
    const res = await request(createServer({ pool })).get('/api/meetings/not-a-uuid/analytics');
    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: 'not_found' });
  });

  it('answers 404 to a caller from another team, so the meeting is not revealed', async () => {
    const token = signJwt({ org: otherOrgId, sub: 'priya' }, SECRET, 3600);
    const res = await request(createServer({ pool, authSecret: SECRET }))
      .get(`/api/meetings/${meetingId}/analytics`)
      .set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: 'not_found' });
  });

  it('answers 200 to a caller from the meeting’s own team', async () => {
    const token = signJwt({ org: orgId, sub: 'priya' }, SECRET, 3600);
    const res = await request(createServer({ pool, authSecret: SECRET }))
      .get(`/api/meetings/${meetingId}/analytics`)
      .set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(200);
    expect(res.body.meetingId).toBe(meetingId);
  });
});
