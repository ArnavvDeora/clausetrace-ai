import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import type { Pool } from 'pg';
import { signJwt, verifyJwt } from '../src/auth/jwt.js';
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
const viewerFor = (org: string): string => signJwt({ org, role: 'viewer' }, SECRET, 3600);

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
  const app = () => createServer({ pool, authSecret: SECRET, allowLinks: true });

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

describe('links and roles', () => {
  const app = () => createServer({ pool, authSecret: SECRET, allowLinks: true });

  it('mints a 30-day viewer link for the service token’s own org', async () => {
    const res = await request(app())
      .post('/api/links')
      .set('authorization', `Bearer ${tokenFor(orgA)}`)
      .expect(201);

    const verified = verifyJwt(res.body.token, SECRET);
    expect(verified.ok && verified.claims).toMatchObject({ org: orgA, role: 'viewer' });
    const days = (Date.parse(res.body.expiresAt) - Date.now()) / 86_400_000;
    expect(days).toBeGreaterThan(29.9);
    expect(days).toBeLessThan(30.1);
  });

  it('does not let a viewer mint links, or a leaked link would never expire', async () => {
    await request(app())
      .post('/api/links')
      .set('authorization', `Bearer ${viewerFor(orgA)}`)
      .expect(403);
  });

  it('does not let a viewer open meetings: only the bot does', async () => {
    await request(app())
      .post('/api/meetings')
      .set('authorization', `Bearer ${viewerFor(orgA)}`)
      .send({ orgId: orgA, title: 'From a browser' })
      .expect(403);
  });

  it('lets a viewer read its own team’s meetings', async () => {
    await request(app())
      .get(`/api/meetings/${meetingInA}`)
      .set('authorization', `Bearer ${viewerFor(orgA)}`)
      .expect(200);
  });

  it('is unavailable with auth off: there is nothing to sign with', async () => {
    await request(createServer({ pool })).post('/api/links').expect(501);
  });
});

describe('tenant gaps', () => {
  const app = () => createServer({ pool, authSecret: SECRET, allowLinks: true, onConsume: () => {} });

  it('refuses to mark another org’s action item done', async () => {
    const { rows } = await pool.query(
      `insert into tasks (org_id, meeting_id, title, source) values ($1, $2, 'ship it', 'meeting') returning id`,
      [orgA, meetingInA],
    );
    await request(app())
      .patch(`/api/action-items/${rows[0].id}`)
      .set('authorization', `Bearer ${tokenFor(orgB)}`)
      .send({ status: 'done' })
      .expect(404);
    const after = await pool.query('select status::text as status from tasks where id = $1', [rows[0].id]);
    expect(after.rows[0].status).toBe('open');
  });

  it('refuses to start a consumer for another org’s meeting', async () => {
    await request(app())
      .post(`/api/meetings/${meetingInA}/consume`)
      .set('authorization', `Bearer ${tokenFor(orgB)}`)
      .expect(404);
  });

  it('keeps /api/search to the public corpus, never another team’s memory', async () => {
    let scope: unknown;
    const server = createServer({
      pool,
      authSecret: SECRET,
      allowLinks: true,
      search: async (req) => {
        scope = req.scope;
        return [];
      },
    });
    await request(server)
      .post('/api/search')
      .set('authorization', `Bearer ${tokenFor(orgB)}`)
      .send({ situationText: 'redis sessions' })
      .expect(200);
    expect(scope).toMatchObject({ sources: ['MINED_PUBLIC', 'SYNTHETIC', 'AUTHORED'] });
  });
});
