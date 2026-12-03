import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import request from 'supertest';
import type { Express } from 'express';
import type { Pool } from 'pg';
import { createPool } from '../../src/db/pool.js';
import { runMigrations } from '../../src/db/migrate.js';
import { createOrg } from '../../src/db/meetings.js';
import { signJwt, verifyJwt } from '../../src/auth/jwt.js';
import { addMembership, createUser } from '../../src/db/accounts.js';
import { createServer } from '../../src/server.js';
import { LOGIN_FAILED } from '../../src/routes/accounts.js';
import { makeMember, TEST_PASSWORD, TEST_SECRET } from '../helpers/accounts.js';

// scrypt is slow on purpose; a busy machine must not turn that into a timeout.
vi.setConfig({ testTimeout: 30_000, hookTimeout: 60_000 });

let pool: Pool;
let org: string;
const app = (): Express => createServer({ pool, authSecret: TEST_SECRET, allowLinks: false });
const login = (server: Express, email: string, password: string, ip: string) =>
  request(server).post('/api/auth/login').set('x-forwarded-for', ip).send({ email, password });
const bearer = (token: string) => `Bearer ${token}`;

beforeAll(async () => {
  pool = createPool();
  await runMigrations(pool);
  org = await createOrg(pool, 'login-org');
});
afterAll(async () => {
  await pool.end();
});

describe('GET /api/auth/status', () => {
  it('says whether accounts are on, before any token', async () => {
    expect((await request(app()).get('/api/auth/status').expect(200)).body).toEqual({ accounts: true });
    expect((await request(createServer({ pool })).get('/api/auth/status').expect(200)).body).toEqual({ accounts: false });
  });

  it('answers 501 to sign-in when auth is off: there is nothing to sign with', async () => {
    await request(createServer({ pool })).post('/api/auth/login').send({ email: 'a@b.co', password: 'whatever-at-all' }).expect(501);
    await request(createServer({ pool })).get('/api/auth/me').expect(501);
  });
});

describe('POST /api/auth/login', () => {
  it('signs a member in with a 7-day account token, whatever the email’s case', async () => {
    const m = await makeMember(pool, org, 'admin', { name: 'Ada' });
    const res = await login(app(), m.email.toUpperCase(), TEST_PASSWORD, '198.51.100.1').expect(200);
    expect(res.body).toMatchObject({
      user: { id: m.userId, email: m.email, name: 'Ada' },
      team: { id: org, name: 'login-org' },
      role: 'admin',
      aliases: [],
    });
    const verified = verifyJwt(res.body.token, TEST_SECRET);
    expect(verified.ok && verified.claims).toMatchObject({ org, sub: m.userId, role: 'admin', tv: 0, kind: 'user' });
    const days = ((verified.ok ? verified.claims.exp! : 0) * 1000 - Date.now()) / 86_400_000;
    expect(days).toBeGreaterThan(6.99);
    expect(days).toBeLessThanOrEqual(7);
  });

  it('gives one generic answer for a wrong password, an unknown email, no password yet and a disabled user', async () => {
    const m = await makeMember(pool, org, 'member');
    const noPassword = await createUser(pool, { email: `nopass-${Date.now()}@test.local`, name: '', passwordHash: null });
    await addMembership(pool, { userId: noPassword.id, orgId: org, role: 'member' });
    const disabled = await makeMember(pool, org, 'member');
    await pool.query('update users set disabled_at = now() where id = $1', [disabled.userId]);
    const server = app();
    const attempts: Array<[string, string, string]> = [
      [m.email, 'wrong-password-1', '198.51.100.2'],
      ['nobody-here@test.local', TEST_PASSWORD, '198.51.100.3'],
      [noPassword.email, TEST_PASSWORD, '198.51.100.4'],
      [disabled.email, TEST_PASSWORD, '198.51.100.5'],
    ];
    for (const [email, password, ip] of attempts) {
      const res = await login(server, email, password, ip);
      expect(res.status).toBe(401);
      expect(res.body).toEqual({ error: 'invalid_credentials', message: LOGIN_FAILED });
    }
  });

  it('allows 5 attempts a minute per IP and email, then refuses even the right password', async () => {
    const m = await makeMember(pool, org, 'member');
    const server = app();
    for (let i = 0; i < 5; i += 1) await login(server, m.email, 'wrong-password-1', '198.51.100.9').expect(401);
    const sixth = await login(server, m.email, TEST_PASSWORD, '198.51.100.9');
    expect(sixth.status).toBe(429);
    expect(sixth.body.error).toBe('too_many_attempts');
    await login(server, m.email, TEST_PASSWORD, '203.0.113.7').expect(200);
  });

  it('signs in to the team the request names when the person is in several', async () => {
    const second = await createOrg(pool, 'login-second');
    const m = await makeMember(pool, org, 'member');
    await addMembership(pool, { userId: m.userId, orgId: second, role: 'viewer' });
    const res = await request(app())
      .post('/api/auth/login')
      .set('x-forwarded-for', '198.51.100.20')
      .send({ email: m.email, password: TEST_PASSWORD, orgId: second })
      .expect(200);
    expect(res.body).toMatchObject({ team: { id: second, name: 'login-second' }, role: 'viewer' });
  });
});

describe('GET /api/auth/me and PATCH /api/me', () => {
  it('returns the person, the team, the role and the aliases', async () => {
    const m = await makeMember(pool, org, 'viewer', { name: 'Vik' });
    const res = await request(app()).get('/api/auth/me').set('authorization', bearer(m.token)).expect(200);
    expect(res.body).toEqual({
      user: { id: m.userId, email: m.email, name: 'Vik' },
      team: { id: org, name: 'login-org' },
      role: 'viewer',
      aliases: [],
    });
  });

  it('refuses a service token: it is not an account', async () => {
    const service = signJwt({ org, sub: 'ingest-worker', role: 'service' }, TEST_SECRET, 60);
    const res = await request(app()).get('/api/auth/me').set('authorization', bearer(service));
    expect(res.status).toBe(403);
    expect(res.body.error).toBe('not_an_account');
  });

  it('lets a person change their own name and aliases', async () => {
    const m = await makeMember(pool, org, 'viewer');
    const res = await request(app())
      .patch('/api/me')
      .set('authorization', bearer(m.token))
      .send({ name: 'Priya S', aliases: ['Speaker 1', 'PS', 'ps'] })
      .expect(200);
    expect(res.body).toMatchObject({ user: { name: 'Priya S' }, aliases: ['Speaker 1', 'PS'] });
  });
});

describe('POST /api/me/password', () => {
  it('refuses a wrong current password with a 403, which does not sign the person out', async () => {
    const m = await makeMember(pool, org, 'member');
    const res = await request(app())
      .post('/api/me/password')
      .set('authorization', bearer(m.token))
      .send({ current: 'not-my-password', next: 'a-brand-new-password' });
    expect(res.status).toBe(403);
    expect(res.body.error).toBe('wrong_password');
  });

  it('refuses a new password under 10 characters', async () => {
    const m = await makeMember(pool, org, 'member');
    const res = await request(app())
      .post('/api/me/password')
      .set('authorization', bearer(m.token))
      .send({ current: TEST_PASSWORD, next: 'short' });
    expect(res.status).toBe(400);
    expect(res.body).toEqual({ error: 'weak_password', message: 'Use at least 10 characters.' });
  });

  it('changes the password, returns a fresh token, and revokes the old one at once', async () => {
    const m = await makeMember(pool, org, 'member');
    const server = app();
    await request(server).get('/api/auth/me').set('authorization', bearer(m.token)).expect(200);
    const res = await request(server)
      .post('/api/me/password')
      .set('authorization', bearer(m.token))
      .send({ current: TEST_PASSWORD, next: 'a-brand-new-password' })
      .expect(200);
    await request(server).get('/api/auth/me').set('authorization', bearer(m.token)).expect(401);
    await request(server).get('/api/auth/me').set('authorization', bearer(res.body.token)).expect(200);
    await login(server, m.email, 'a-brand-new-password', '198.51.100.30').expect(200);
  });

  it('throttles wrong current-password guesses: 5 a minute, then 429', async () => {
    const m = await makeMember(pool, org, 'member');
    const server = app();
    const change = (current: string) =>
      request(server).post('/api/me/password').set('authorization', bearer(m.token)).send({ current, next: 'a-brand-new-password' });
    for (let i = 0; i < 5; i += 1) expect((await change('not-my-password')).status).toBe(403);
    const sixth = await change(TEST_PASSWORD);
    expect(sixth.status).toBe(429);
    expect(sixth.body.error).toBe('too_many_attempts');
  });
});

describe('PATCH /api/me aliases', () => {
  it('refuses a blank alias', async () => {
    const m = await makeMember(pool, org, 'viewer');
    await request(app()).patch('/api/me').set('authorization', bearer(m.token)).send({ aliases: ['ok', '   '] }).expect(400);
  });
});
