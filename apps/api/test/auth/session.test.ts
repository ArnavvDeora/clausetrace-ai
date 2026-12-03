import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Pool } from 'pg';
import { createPool } from '../../src/db/pool.js';
import { runMigrations } from '../../src/db/migrate.js';
import { createOrg } from '../../src/db/meetings.js';
import { signJwt } from '../../src/auth/jwt.js';
import { createAuthenticator, MEMBERSHIP_CACHE_MS } from '../../src/auth/session.js';
import { makeMember, userToken, TEST_SECRET } from '../helpers/accounts.js';

let pool: Pool;
let org: string;
let other: string;

beforeAll(async () => {
  pool = createPool();
  await runMigrations(pool);
  org = await createOrg(pool, 'session-org');
  other = await createOrg(pool, 'session-other');
});
afterAll(async () => {
  await pool.end();
});

describe('an account token', () => {
  it('is let in with the role from the database, not the one in the token', async () => {
    const m = await makeMember(pool, org, 'member');
    const auth = createAuthenticator({ secret: TEST_SECRET, pool, allowLinks: false });
    expect(await auth.authenticate(userToken(org, m.userId, 'owner'))).toEqual({
      ok: true,
      principal: { kind: 'user', orgId: org, role: 'member', userId: m.userId },
    });
  });

  it('is refused for a team the person is not in', async () => {
    const m = await makeMember(pool, org, 'member');
    const auth = createAuthenticator({ secret: TEST_SECRET, pool, allowLinks: false });
    expect(await auth.authenticate(userToken(other, m.userId, 'member'))).toEqual({ ok: false, reason: 'not_a_member' });
  });

  it('is refused once its token_version is out of date', async () => {
    const m = await makeMember(pool, org, 'admin');
    await pool.query('update users set token_version = token_version + 1 where id = $1', [m.userId]);
    const auth = createAuthenticator({ secret: TEST_SECRET, pool, allowLinks: false });
    expect(await auth.authenticate(m.token)).toEqual({ ok: false, reason: 'revoked' });
  });

  it('is refused for a disabled user', async () => {
    const m = await makeMember(pool, org, 'member');
    await pool.query('update users set disabled_at = now() where id = $1', [m.userId]);
    const auth = createAuthenticator({ secret: TEST_SECRET, pool, allowLinks: false });
    expect(await auth.authenticate(m.token)).toEqual({ ok: false, reason: 'disabled' });
  });

  it('is refused with no database to check it against', async () => {
    const auth = createAuthenticator({ secret: TEST_SECRET, allowLinks: false });
    const token = userToken(org, '3f8a1c2e-0000-4000-8000-0000000000bb', 'member');
    expect(await auth.authenticate(token)).toEqual({ ok: false, reason: 'not_a_member' });
  });
});

describe('the membership cache', () => {
  it('serves a removed member for at most 30 seconds', async () => {
    let t = 1_000_000;
    const m = await makeMember(pool, org, 'member');
    const auth = createAuthenticator({ secret: TEST_SECRET, pool, allowLinks: false, now: () => t });
    expect((await auth.authenticate(m.token)).ok).toBe(true);
    await pool.query('delete from memberships where user_id = $1', [m.userId]);
    t += MEMBERSHIP_CACHE_MS - 1;
    expect((await auth.authenticate(m.token)).ok).toBe(true);
    t += 1;
    expect(await auth.authenticate(m.token)).toEqual({ ok: false, reason: 'not_a_member' });
  });

  it('forgets a user at once when told to', async () => {
    const m = await makeMember(pool, org, 'member');
    const auth = createAuthenticator({ secret: TEST_SECRET, pool, allowLinks: false });
    expect((await auth.authenticate(m.token)).ok).toBe(true);
    await pool.query(`update memberships set role = 'viewer' where user_id = $1`, [m.userId]);
    auth.invalidateUser(m.userId);
    const after = await auth.authenticate(m.token);
    expect(after.ok && after.principal.role).toBe('viewer');
  });

  it('never keeps an entry longer than 30 seconds, whatever it is asked', async () => {
    let t = 0;
    const m = await makeMember(pool, org, 'member');
    const auth = createAuthenticator({ secret: TEST_SECRET, pool, allowLinks: false, cacheMs: 600_000, now: () => t });
    await auth.authenticate(m.token);
    await pool.query('delete from memberships where user_id = $1', [m.userId]);
    t += MEMBERSHIP_CACHE_MS;
    expect((await auth.authenticate(m.token)).ok).toBe(false);
  });
});

describe('other tokens', () => {
  it('lets a legacy viewer link in, as a Member, only while links are allowed', async () => {
    const link = signJwt({ org, sub: 'link', role: 'viewer' }, TEST_SECRET, 3600);
    expect(await createAuthenticator({ secret: TEST_SECRET, pool, allowLinks: false }).authenticate(link)).toEqual({
      ok: false,
      reason: 'links_disabled',
    });
    expect(await createAuthenticator({ secret: TEST_SECRET, pool, allowLinks: true }).authenticate(link)).toEqual({
      ok: true,
      principal: { kind: 'link', orgId: org, role: 'member', userId: null },
    });
  });

  it('keeps service tokens working unchanged, with or without a role claim', async () => {
    const auth = createAuthenticator({ secret: TEST_SECRET, pool, allowLinks: false });
    const service = { ok: true, principal: { kind: 'service', orgId: org, role: 'service', userId: null } };
    expect(await auth.authenticate(signJwt({ org, sub: 'ingest-worker', role: 'service' }, TEST_SECRET, 60))).toEqual(service);
    expect(await auth.authenticate(signJwt({ org, sub: 'priya' }, TEST_SECRET, 60))).toEqual(service);
  });

  it('refuses a forged token and an account role with no account behind it', async () => {
    const auth = createAuthenticator({ secret: TEST_SECRET, pool, allowLinks: false });
    expect(await auth.authenticate(signJwt({ org }, 'another-secret-entirely', 60))).toEqual({ ok: false, reason: 'bad_signature' });
    expect(await auth.authenticate(signJwt({ org, role: 'owner' }, TEST_SECRET, 60))).toEqual({ ok: false, reason: 'unknown_role' });
  });
});
