import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import request from 'supertest';
import { randomUUID } from 'node:crypto';
import type { Express } from 'express';
import type { Pool } from 'pg';
import { createPool } from '../../src/db/pool.js';
import { runMigrations } from '../../src/db/migrate.js';
import { createMeeting, createOrg } from '../../src/db/meetings.js';
import { createServer } from '../../src/server.js';
import { INVITE_GONE, LAST_OWNER, LINK_GONE, OWNER_ONLY } from '../../src/routes/team.js';
import { addMembership, createUser } from '../../src/db/accounts.js';
import { makeMember, TEST_PASSWORD, TEST_SECRET, type TestMember } from '../helpers/accounts.js';

// scrypt is slow on purpose; a busy machine must not turn that into a timeout.
vi.setConfig({ testTimeout: 30_000, hookTimeout: 60_000 });

const WEB = 'https://ct.test';
let pool: Pool;
const removed: Array<[string, string]> = [];
const app = (): Express =>
  createServer({ pool, authSecret: TEST_SECRET, allowLinks: false, webUrl: WEB, onMemberRemoved: (u, o) => removed.push([u, o]) });
const bearer = (m: TestMember | string) => `Bearer ${typeof m === 'string' ? m : m.token}`;
const tokenOf = (link: string, kind: 'invite' | 'reset'): string => {
  expect(link.startsWith(`${WEB}/#${kind}=`)).toBe(true);
  return link.slice(`${WEB}/#${kind}=`.length);
};
const newEmail = () => `person-${randomUUID()}@test.local`;

/** A fresh team with an Owner and an Admin, so tests never see each other's members. */
async function team(name: string): Promise<{ org: string; owner: TestMember; admin: TestMember }> {
  const org = await createOrg(pool, name);
  return { org, owner: await makeMember(pool, org, 'owner'), admin: await makeMember(pool, org, 'admin') };
}

beforeAll(async () => {
  pool = createPool();
  await runMigrations(pool);
});
afterAll(async () => {
  await pool.end();
});

describe('invites', () => {
  it('an Admin invites by link; the link opens once, and accepting signs the new person in', async () => {
    const t = await team('team-invite');
    const server = app();
    const email = newEmail();
    const created = await request(server).post('/api/invites').set('authorization', bearer(t.admin)).send({ email, role: 'member' }).expect(201);
    const token = tokenOf(created.body.link, 'invite');
    expect(Date.parse(created.body.expiresAt) - Date.now()).toBeGreaterThan(6.99 * 86_400_000);

    expect((await request(server).post('/api/invites/lookup').send({ token: token }).expect(200)).body).toMatchObject({ team: 'team-invite', role: 'member', email });
    const pending = await request(server).get('/api/invites').set('authorization', bearer(t.admin)).expect(200);
    expect(pending.body.map((i: { email: string }) => i.email)).toContain(email);

    const accepted = await request(server).post('/api/invites/accept').send({ token: token, name: 'Nia', password: TEST_PASSWORD }).expect(200);
    expect(accepted.body).toMatchObject({ user: { email, name: 'Nia' }, team: { id: t.org }, role: 'member' });
    await request(server).get('/api/auth/me').set('authorization', bearer(accepted.body.token)).expect(200);

    const again = await request(server).post('/api/invites/accept').send({ token: token, name: 'Nia', password: TEST_PASSWORD });
    expect(again.status).toBe(410);
    expect(again.body).toEqual({ error: 'invite_invalid', message: INVITE_GONE });
    await request(server).post('/api/invites/lookup').send({ token: token }).expect(410);
  });

  it('an expired or cancelled invite is gone', async () => {
    const t = await team('team-invite-dead');
    const server = app();
    const expired = await request(server).post('/api/invites').set('authorization', bearer(t.admin)).send({ email: newEmail(), role: 'viewer' }).expect(201);
    await pool.query(`update invites set expires_at = now() - interval '1 second' where id = $1`, [expired.body.id]);
    await request(server).post('/api/invites/lookup').send({ token: tokenOf(expired.body.link, 'invite') }).expect(410);

    const cancelled = await request(server).post('/api/invites').set('authorization', bearer(t.admin)).send({ email: newEmail(), role: 'viewer' }).expect(201);
    await request(server).delete(`/api/invites/${cancelled.body.id}`).set('authorization', bearer(t.admin)).expect(204);
    await request(server).post('/api/invites/accept').send({ token: tokenOf(cancelled.body.link, 'invite'), name: 'X', password: TEST_PASSWORD }).expect(410);
  });

  it('only Owners and Admins invite, and nobody invites an Owner', async () => {
    const t = await team('team-invite-roles');
    const member = await makeMember(pool, t.org, 'member');
    const server = app();
    const email = newEmail();
    const refused = await request(server).post('/api/invites').set('authorization', bearer(member)).send({ email, role: 'viewer' });
    expect(refused.status).toBe(403);
    expect(refused.body.reason).toBe('This needs the Admin role or higher.');
    await request(server).post('/api/invites').set('authorization', bearer(t.admin)).send({ email, role: 'owner' }).expect(400);
    await request(server).post('/api/invites').set('authorization', bearer(t.admin)).send({ email, role: 'admin' }).expect(201);
  });

  it('refuses to invite someone already in the team', async () => {
    const t = await team('team-invite-dup');
    const res = await request(app()).post('/api/invites').set('authorization', bearer(t.owner)).send({ email: t.admin.email, role: 'member' });
    expect(res.status).toBe(409);
    expect(res.body.error).toBe('already_member');
  });

  it('a person with an account joins a second team with their existing password', async () => {
    const t = await team('team-second');
    const elsewhere = await createOrg(pool, 'team-elsewhere');
    const existing = await makeMember(pool, elsewhere, 'member');
    const server = app();
    const created = await request(server).post('/api/invites').set('authorization', bearer(t.admin)).send({ email: existing.email, role: 'viewer' }).expect(201);
    const token = tokenOf(created.body.link, 'invite');
    const wrong = await request(server).post('/api/invites/accept').send({ token: token, name: 'Ignored', password: 'not-the-password' });
    expect(wrong.status).toBe(403);
    expect(wrong.body.error).toBe('wrong_password');
    const ok = await request(server).post('/api/invites/accept').send({ token: token, name: 'Ignored', password: TEST_PASSWORD }).expect(200);
    expect(ok.body).toMatchObject({ user: { id: existing.userId }, team: { id: t.org }, role: 'viewer' });
  });

  it('refuses a password under 10 characters', async () => {
    const t = await team('team-invite-weak');
    const server = app();
    const created = await request(server).post('/api/invites').set('authorization', bearer(t.admin)).send({ email: newEmail(), role: 'member' }).expect(201);
    const res = await request(server).post('/api/invites/accept').send({ token: tokenOf(created.body.link, 'invite'), name: 'Short', password: 'short' });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('weak_password');
  });

  it('answers 409 email_taken, not 500, when the email gets an account between the check and the claim', async () => {
    const t = await team('team-invite-race');
    const server = app();
    const email = newEmail();
    const created = await request(server).post('/api/invites').set('authorization', bearer(t.admin)).send({ email, role: 'member' }).expect(201);
    const token = tokenOf(created.body.link, 'invite');
    // Simulate the race: the account appears after the route's lookup. The route sees no user, then the insert collides.
    const { findUserByEmail } = await import('../../src/db/accounts.js');
    expect(await findUserByEmail(pool, email)).toBeNull();
    const realQuery = pool.query.bind(pool);
    let injected = false;
    (pool as unknown as { query: unknown }).query = (...args: unknown[]) => {
      const out = (realQuery as (...a: unknown[]) => Promise<unknown>)(...args);
      if (!injected && typeof args[0] === 'string' && args[0].includes('from users where email')) {
        injected = true;
        return out.then(async (r) => {
          await realQuery(`insert into users (email, name, password_hash) values ($1, 'Racer', null)`, [email]);
          return r;
        });
      }
      return out;
    };
    try {
      const res = await request(server).post('/api/invites/accept').send({ token: token, name: 'Nia', password: TEST_PASSWORD });
      expect(res.status).toBe(409);
      expect(res.body).toMatchObject({ error: 'email_taken' });
    } finally {
      (pool as unknown as { query: unknown }).query = realQuery;
    }
  });
});

describe('invite access', () => {
  it('another team’s invite id is not found, and Members and Viewers cannot list invites', async () => {
    const a = await team('team-inv-a');
    const b = await team('team-inv-b');
    const server = app();
    const inv = await request(server).post('/api/invites').set('authorization', bearer(a.admin)).send({ email: newEmail(), role: 'viewer' }).expect(201);
    await request(server).delete(`/api/invites/${inv.body.id}`).set('authorization', bearer(b.owner)).expect(404);
    for (const role of ['member', 'viewer'] as const) {
      const m = await makeMember(pool, a.org, role);
      await request(server).get('/api/invites').set('authorization', bearer(m)).expect(403);
    }
  });

  it('an account with no password gets no_password, not wrong_password', async () => {
    const t = await team('team-nopw');
    const email = newEmail();
    await createUser(pool, { email, name: 'Nopw', passwordHash: null });
    const server = app();
    const created = await request(server).post('/api/invites').set('authorization', bearer(t.admin)).send({ email, role: 'viewer' }).expect(201);
    const res = await request(server).post('/api/invites/accept').send({ token: tokenOf(created.body.link, 'invite'), name: 'X', password: TEST_PASSWORD });
    expect(res.status).toBe(403);
    expect(res.body.error).toBe('no_password');
  });

  it('throttles password guesses on an existing account’s invite', async () => {
    const t = await team('team-throttle');
    const elsewhere = await createOrg(pool, 'team-throttle-else');
    const existing = await makeMember(pool, elsewhere, 'member');
    const server = app();
    const created = await request(server).post('/api/invites').set('authorization', bearer(t.admin)).send({ email: existing.email, role: 'viewer' }).expect(201);
    const inviteToken = tokenOf(created.body.link, 'invite');
    const statuses: number[] = [];
    for (let i = 0; i < 7; i++) statuses.push((await request(server).post('/api/invites/accept').set('x-forwarded-for', '198.51.100.77').send({ token: inviteToken, name: 'X', password: 'wrong-guess-pass' })).status);
    expect(statuses.slice(0, 5).every((x) => x === 403)).toBe(true);
    expect(statuses).toContain(429);
  });
});

describe('tokens never ride in the path', () => {
  it('rejects a lookup or accept without a token in the body, and has no token-in-path routes', async () => {
    const server = app();
    await request(server).post('/api/invites/lookup').send({}).expect(400);
    await request(server).post('/api/invites/lookup').send({ token: 'x'.repeat(201) }).expect(400);
    await request(server).post('/api/invites/accept').send({ name: 'X', password: TEST_PASSWORD }).expect(400);
    await request(server).post('/api/password-links/lookup').send({}).expect(400);
    await request(server).post('/api/password-links/use').send({ password: TEST_PASSWORD }).expect(400);
    expect((await request(server).get('/api/invites/sometoken')).status).toBeGreaterThanOrEqual(401);
    expect((await request(server).get('/api/password-links/sometoken')).status).toBeGreaterThanOrEqual(401);
  });
});

describe('members', () => {
  it('lists the team for any role, with roles and aliases', async () => {
    const t = await team('team-list');
    const viewer = await makeMember(pool, t.org, 'viewer');
    const res = await request(app()).get('/api/members').set('authorization', bearer(viewer)).expect(200);
    expect(res.body.map((m: { role: string }) => m.role).sort()).toEqual(['admin', 'owner', 'viewer']);
    expect(res.body[0]).toHaveProperty('aliases');
  });

  it('an Admin changes roles and aliases, but cannot change or make an Owner', async () => {
    const t = await team('team-roles');
    const m = await makeMember(pool, t.org, 'member');
    const server = app();
    const promoted = await request(server).patch(`/api/members/${m.userId}`).set('authorization', bearer(t.admin)).send({ role: 'admin', aliases: ['Speaker 3'] }).expect(200);
    expect(promoted.body).toMatchObject({ role: 'admin', aliases: ['Speaker 3'] });

    const makeOwner = await request(server).patch(`/api/members/${m.userId}`).set('authorization', bearer(t.admin)).send({ role: 'owner' });
    expect(makeOwner.status).toBe(403);
    expect(makeOwner.body.reason).toBe(OWNER_ONLY);
    await request(server).patch(`/api/members/${t.owner.userId}`).set('authorization', bearer(t.admin)).send({ role: 'member' }).expect(403);
    await request(server).delete(`/api/members/${t.owner.userId}`).set('authorization', bearer(t.admin)).expect(403);
    await request(server).post(`/api/members/${t.owner.userId}/reset-link`).set('authorization', bearer(t.admin)).expect(403);
    // Naming who someone is in a transcript is not power: an Admin may alias an Owner.
    await request(server).patch(`/api/members/${t.owner.userId}`).set('authorization', bearer(t.admin)).send({ aliases: ['Boss'] }).expect(200);
  });

  it('a Member cannot change roles, remove people or make reset links', async () => {
    const t = await team('team-member-cannot');
    const m = await makeMember(pool, t.org, 'member');
    const server = app();
    await request(server).patch(`/api/members/${t.admin.userId}`).set('authorization', bearer(m)).send({ role: 'viewer' }).expect(403);
    await request(server).delete(`/api/members/${t.admin.userId}`).set('authorization', bearer(m)).expect(403);
    await request(server).post(`/api/members/${t.admin.userId}/reset-link`).set('authorization', bearer(m)).expect(403);
  });

  it('a role change reaches the person’s next request at once', async () => {
    const t = await team('team-demote');
    const m = await makeMember(pool, t.org, 'member');
    const meeting = await createMeeting(pool, { orgId: t.org, title: 'Demote', severity: 'SEV-3' });
    const server = app();
    await request(server).put(`/api/meetings/${meeting}/agenda`).set('authorization', bearer(m)).send({ items: ['a'] }).expect(200);
    await request(server).patch(`/api/members/${m.userId}`).set('authorization', bearer(t.owner)).send({ role: 'viewer' }).expect(200);
    await request(server).put(`/api/meetings/${meeting}/agenda`).set('authorization', bearer(m)).send({ items: ['b'] }).expect(403);
  });

  it('the last Owner can be neither demoted nor removed', async () => {
    const t = await team('team-last');
    const server = app();
    const demote = await request(server).patch(`/api/members/${t.owner.userId}`).set('authorization', bearer(t.owner)).send({ role: 'admin' });
    expect(demote.status).toBe(409);
    expect(demote.body).toEqual({ error: 'last_owner', reason: LAST_OWNER });
    await request(server).delete(`/api/members/${t.owner.userId}`).set('authorization', bearer(t.owner)).expect(409);
    await request(server).patch(`/api/members/${t.admin.userId}`).set('authorization', bearer(t.owner)).send({ role: 'owner' }).expect(200);
    await request(server).patch(`/api/members/${t.owner.userId}`).set('authorization', bearer(t.owner)).send({ role: 'admin' }).expect(200);
  });

  it('removing someone signs them out on their next request and closes their sockets', async () => {
    const t = await team('team-remove');
    const m = await makeMember(pool, t.org, 'member');
    const server = app();
    await request(server).get('/api/auth/me').set('authorization', bearer(m)).expect(200);
    await request(server).delete(`/api/members/${m.userId}`).set('authorization', bearer(t.admin)).expect(204);
    await request(server).get('/api/auth/me').set('authorization', bearer(m)).expect(401);
    expect(removed).toContainEqual([m.userId, t.org]);
  });

  it('keeps one team’s Owner away from another team’s members', async () => {
    const a = await team('team-iso-a');
    const b = await team('team-iso-b');
    await request(app()).patch(`/api/members/${a.owner.userId}`).set('authorization', bearer(b.owner)).send({ role: 'viewer' }).expect(404);
    await request(app()).delete(`/api/members/${a.admin.userId}`).set('authorization', bearer(b.owner)).expect(404);
  });
});

describe('reset links', () => {
  it('an Admin makes a one-time 24 h link; using it sets the password and ends old sessions', async () => {
    const t = await team('team-reset');
    const m = await makeMember(pool, t.org, 'member');
    const server = app();
    const res = await request(server).post(`/api/members/${m.userId}/reset-link`).set('authorization', bearer(t.admin)).expect(201);
    const token = tokenOf(res.body.link, 'reset');
    expect(Date.parse(res.body.expiresAt) - Date.now()).toBeLessThanOrEqual(86_400_000);
    expect((await request(server).post('/api/password-links/lookup').send({ token: token }).expect(200)).body).toMatchObject({ team: 'team-reset', email: m.email });

    const set = await request(server).post('/api/password-links/use').send({ token: token, password: 'a-whole-new-password' }).expect(200);
    expect(set.body.user.id).toBe(m.userId);
    await request(server).get('/api/auth/me').set('authorization', bearer(m)).expect(401);
    await request(server).post('/api/auth/login').set('x-forwarded-for', '198.51.100.40').send({ email: m.email, password: 'a-whole-new-password' }).expect(200);

    const reuse = await request(server).post('/api/password-links/use').send({ token: token, password: 'yet-another-password' });
    expect(reuse.status).toBe(410);
    expect(reuse.body).toEqual({ error: 'link_invalid', message: LINK_GONE });
  });
});

describe('reset links across teams', () => {
  it('refuses a reset link for someone who also belongs to another team', async () => {
    const a = await team('team-multi-a');
    const b = await team('team-multi-b');
    const x = await makeMember(pool, a.org, 'member');
    await addMembership(pool, { userId: x.userId, orgId: b.org, role: 'owner' });
    const res = await request(app()).post(`/api/members/${x.userId}/reset-link`).set('authorization', bearer(a.admin));
    expect(res.status).toBe(409);
    expect(res.body.error).toBe('multi_team_account');
  });

  it('a link made before the person was removed no longer works', async () => {
    const t = await team('team-reset-removed');
    const m = await makeMember(pool, t.org, 'member');
    const server = app();
    const res = await request(server).post(`/api/members/${m.userId}/reset-link`).set('authorization', bearer(t.admin)).expect(201);
    const token = tokenOf(res.body.link, 'reset');
    await request(server).delete(`/api/members/${m.userId}`).set('authorization', bearer(t.admin)).expect(204);
    await request(server).post('/api/password-links/lookup').send({ token: token }).expect(410);
    await request(server).post('/api/password-links/use').send({ token: token, password: 'a-whole-new-password' }).expect(410);
  });

  it('a link made while the person is in one team dies when they join a second', async () => {
    const a = await team('team-reset-join-a');
    const b = await team('team-reset-join-b');
    const x = await makeMember(pool, a.org, 'member');
    const server = app();
    const res = await request(server).post(`/api/members/${x.userId}/reset-link`).set('authorization', bearer(a.admin)).expect(201);
    const token = tokenOf(res.body.link, 'reset');
    const inv = await request(server).post('/api/invites').set('authorization', bearer(b.admin)).send({ email: x.email, role: 'viewer' }).expect(201);
    await request(server).post('/api/invites/accept').send({ token: tokenOf(inv.body.link, 'invite'), name: 'X', password: TEST_PASSWORD }).expect(200);
    await request(server).post('/api/password-links/use').send({ token: token, password: 'a-whole-new-password' }).expect(410);
  });

  it('a link whose membership vanished without the removal path is still refused', async () => {
    const t = await team('team-reset-orphan');
    const m = await makeMember(pool, t.org, 'member');
    const server = app();
    const res = await request(server).post(`/api/members/${m.userId}/reset-link`).set('authorization', bearer(t.admin)).expect(201);
    await pool.query('delete from memberships where user_id = $1 and org_id = $2', [m.userId, t.org]);
    await request(server).post('/api/password-links/use').send({ token: tokenOf(res.body.link, 'reset'), password: 'a-whole-new-password' }).expect(410);
  });
});

describe('team rename', () => {
  it('is the Owner’s alone', async () => {
    const t = await team('team-rename');
    const server = app();
    await request(server).patch('/api/team').set('authorization', bearer(t.admin)).send({ name: 'Nope' }).expect(403);
    const res = await request(server).patch('/api/team').set('authorization', bearer(t.owner)).send({ name: 'Acme Ops' }).expect(200);
    expect(res.body).toEqual({ id: t.org, name: 'Acme Ops' });
  });
});
