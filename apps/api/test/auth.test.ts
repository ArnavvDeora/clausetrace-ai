import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import type { Pool } from 'pg';
import { signJwt } from '../src/auth/jwt.js';
import { createPool } from '../src/db/pool.js';
import { runMigrations } from '../src/db/migrate.js';
import { createOrg, createMeeting } from '../src/db/meetings.js';
import { createServer } from '../src/server.js';

const SECRET = 'a-test-secret-that-is-long-enough';

let pool: Pool;
let orgA: string;
let orgB: string;
let meetingInA: string;

const tokenFor = (org: string): string => signJwt({ org, sub: 'priya' }, SECRET, 3600);

beforeAll(async () => {
  pool = createPool();
  await runMigrations(pool);
  orgA = await createOrg(pool, 'auth-org-a');
  orgB = await createOrg(pool, 'auth-org-b');
  meetingInA = await createMeeting(pool, { orgId: orgA, title: 'Org A', severity: 'SEV-1' });
});
afterAll(async () => {
  await pool.end();
});

describe('with no secret configured — the development default', () => {
  it('serves without a token, so a local demo needs no login', () => {
    // Auth that cannot be turned off makes the demo path a second system nobody
    // exercises. The api says which mode it is in at startup instead.
    return request(createServer({ pool }))
      .get(`/api/meetings/${meetingInA}`)
      .expect(200);
  });
});

describe('with a secret configured', () => {
  const app = () => createServer({ pool, authSecret: SECRET });

  it('refuses a request with no token', async () => {
    const res = await request(app()).get(`/api/meetings/${meetingInA}`);
    expect(res.status).toBe(401);
    expect(res.body).toEqual({ error: 'unauthorized' });
  });

  it('refuses a token signed by somebody else', async () => {
    const res = await request(app())
      .get(`/api/meetings/${meetingInA}`)
      .set('authorization', `Bearer ${signJwt({ org: orgA }, 'the-wrong-secret-entirely', 3600)}`);
    expect(res.status).toBe(401);
  });

  it('refuses an expired token', async () => {
    const res = await request(app())
      .get(`/api/meetings/${meetingInA}`)
      .set('authorization', `Bearer ${signJwt({ org: orgA }, SECRET, -10)}`);
    expect(res.status).toBe(401);
  });

  it('serves a meeting to its own org', async () => {
    const res = await request(app())
      .get(`/api/meetings/${meetingInA}`)
      .set('authorization', `Bearer ${tokenFor(orgA)}`);
    expect(res.status).toBe(200);
    expect(res.body.id).toBe(meetingInA);
  });

  it('hides another org’s meeting behind a 404, not a 403', async () => {
    // 403 confirms the meeting exists. A tenant should not be able to enumerate
    // another tenant's meeting ids by watching which ones answer differently.
    const res = await request(app())
      .get(`/api/meetings/${meetingInA}`)
      .set('authorization', `Bearer ${tokenFor(orgB)}`);
    expect(res.status).toBe(404);
  });

  it('refuses to close another org’s meeting', async () => {
    const res = await request(app())
      .post(`/api/meetings/${meetingInA}/close`)
      .set('authorization', `Bearer ${tokenFor(orgB)}`);
    expect(res.status).toBe(404);
  });

  it('refuses to read another org’s post-mortem', async () => {
    const res = await request(app())
      .get(`/api/meetings/${meetingInA}/postmortem`)
      .set('authorization', `Bearer ${tokenFor(orgB)}`);
    expect(res.status).toBe(404);
  });

  it('creates a meeting in the caller’s org, ignoring any org in the body', async () => {
    // The body is attacker-controlled and the token is not.
    const res = await request(app())
      .post('/api/meetings')
      .set('authorization', `Bearer ${tokenFor(orgB)}`)
      .send({ orgId: orgA, title: 'Sneaky', severity: 'SEV-3' });

    expect(res.status).toBe(201);
    const { rows } = await pool.query('select org_id from meetings where id = $1', [res.body.id]);
    expect(rows[0].org_id).toBe(orgB);
  });

  it('leaves the health endpoint open, because a probe has no token', async () => {
    await request(app()).get('/api/health').expect(200);
  });
});
