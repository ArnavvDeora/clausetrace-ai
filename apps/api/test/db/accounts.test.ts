import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import { createPool } from '../../src/db/pool.js';
import { runMigrations } from '../../src/db/migrate.js';
import { createOrg } from '../../src/db/meetings.js';
import { hashToken } from '../../src/auth/tokens.js';
import {
  addMembership,
  changeMemberRole,
  claimInvite,
  consumePasswordLink,
  createInvite,
  createPasswordLink,
  createUser,
  findInvite,
  findPasswordLink,
  findUserByEmail,
  firstMembership,
  getMember,
  getMembershipAuth,
  getOrgName,
  getUser,
  listMembers,
  listPendingInvites,
  makeOwner,
  normaliseAliases,
  removeMember,
  renameOrg,
  revokeInvite,
  setMemberAliases,
  setPassword,
} from '../../src/db/accounts.js';

let pool: Pool;
const email = () => `${randomUUID()}@Test.Local`;
const newUser = (name = 'Priya') => createUser(pool, { email: email(), name, passwordHash: 'scrypt$x' });

beforeAll(async () => {
  pool = createPool();
  await runMigrations(pool);
});
afterAll(async () => {
  await pool.end();
});

describe('users', () => {
  it('finds a user by email without regard to case, and refuses a second account for it', async () => {
    const address = email();
    const u = await createUser(pool, { email: address, name: ' Priya ', passwordHash: null });
    expect(u).toMatchObject({ name: 'Priya', passwordHash: null, tokenVersion: 0, disabledAt: null });
    expect((await findUserByEmail(pool, address.toUpperCase()))?.id).toBe(u.id);
    await expect(createUser(pool, { email: address.toLowerCase(), name: 'x', passwordHash: null })).rejects.toThrow();
  });

  it('bumps token_version when the password changes', async () => {
    const u = await newUser();
    expect(await setPassword(pool, u.id, 'scrypt$y')).toBe(1);
    expect(await setPassword(pool, u.id, 'scrypt$z')).toBe(2);
  });
});

describe('memberships', () => {
  it('records a role and aliases per team, and lists the team', async () => {
    const org = await createOrg(pool, 'acc-members');
    const u = await newUser('Dev');
    expect(await addMembership(pool, { userId: u.id, orgId: org, role: 'member' })).toBe(true);
    expect(await addMembership(pool, { userId: u.id, orgId: org, role: 'admin' })).toBe(false);
    expect(await getMembershipAuth(pool, u.id, org)).toEqual({ tokenVersion: 0, disabledAt: null, role: 'member', aliases: [] });
    expect(await firstMembership(pool, u.id)).toEqual({ orgId: org, role: 'member' });

    const updated = await setMemberAliases(pool, org, u.id, [' Speaker 2 ', 'speaker 2', '', 'Devraj']);
    expect(updated?.aliases).toEqual(['Speaker 2', 'Devraj']);
    expect((await listMembers(pool, org)).map((m) => m.userId)).toEqual([u.id]);
  });

  it('normalises aliases: trimmed, de-duplicated, at most 20 of 80 characters', () => {
    const many = Array.from({ length: 30 }, (_, i) => `name ${i}`);
    expect(normaliseAliases(many)).toHaveLength(20);
    expect(normaliseAliases(['x'.repeat(100)])[0]).toHaveLength(80);
  });
});

describe('the last-Owner invariant', () => {
  it('refuses to demote or remove the only Owner', async () => {
    const org = await createOrg(pool, 'acc-last-owner');
    const owner = await newUser('Olive');
    await makeOwner(pool, owner.id, org);
    expect(await changeMemberRole(pool, org, owner.id, 'admin', 'owner')).toBe('last_owner');
    expect(await removeMember(pool, org, owner.id, 'owner')).toBe('last_owner');
    expect((await getMember(pool, org, owner.id))?.role).toBe('owner');
  });

  it('allows it once there is a second Owner, and says not_found for a stranger', async () => {
    const org = await createOrg(pool, 'acc-two-owners');
    const a = await newUser('A');
    const b = await newUser('B');
    await makeOwner(pool, a.id, org);
    await addMembership(pool, { userId: b.id, orgId: org, role: 'member' });
    expect(await changeMemberRole(pool, org, b.id, 'owner', 'owner')).toBe('ok');
    expect(await changeMemberRole(pool, org, a.id, 'viewer', 'owner')).toBe('ok');
    expect(await removeMember(pool, org, randomUUID(), 'owner')).toBe('not_found');
  });

  it('holds when two Owners demote each other at the same moment', async () => {
    const org = await createOrg(pool, 'acc-race');
    const a = await newUser('A');
    const b = await newUser('B');
    await makeOwner(pool, a.id, org);
    await makeOwner(pool, b.id, org);
    const outcomes = await Promise.all([
      changeMemberRole(pool, org, a.id, 'member', 'owner'),
      changeMemberRole(pool, org, b.id, 'member', 'owner'),
    ]);
    expect(outcomes.sort()).toEqual(['last_owner', 'ok']);
    const owners = (await listMembers(pool, org)).filter((m) => m.role === 'owner');
    expect(owners).toHaveLength(1);
  });
});

describe('invites', () => {
  it('stores only the token hash, and is found by the token until claimed', async () => {
    const org = await createOrg(pool, 'acc-invites');
    const address = email();
    const invite = await createInvite(pool, { orgId: org, email: address, role: 'member', invitedBy: null });
    const { rows } = await pool.query('select token_hash from invites where id = $1', [invite.id]);
    expect(rows[0].token_hash).toBe(hashToken(invite.token));
    expect(rows[0].token_hash).not.toBe(invite.token);

    expect(await findInvite(pool, invite.token)).toMatchObject({ orgId: org, teamName: 'acc-invites', role: 'member' });
    expect(await listPendingInvites(pool, org)).toHaveLength(1);

    const claimed = await claimInvite(pool, invite.id, { name: 'New Person', passwordHash: 'scrypt$x' });
    expect(claimed?.orgId).toBe(org);
    expect((await getMember(pool, org, claimed!.userId))?.role).toBe('member');
    expect(await findInvite(pool, invite.token)).toBeNull();
    expect(await claimInvite(pool, invite.id, { name: 'Again', passwordHash: 'scrypt$x' })).toBeNull();
  });

  it('is dead once expired or revoked, and a new invite revokes the older one', async () => {
    const org = await createOrg(pool, 'acc-invites-dead');
    const address = email();
    const expired = await createInvite(pool, { orgId: org, email: email(), role: 'viewer', invitedBy: null });
    await pool.query(`update invites set expires_at = now() - interval '1 minute' where id = $1`, [expired.id]);
    expect(await findInvite(pool, expired.token)).toBeNull();

    const revoked = await createInvite(pool, { orgId: org, email: email(), role: 'viewer', invitedBy: null });
    expect(await revokeInvite(pool, org, revoked.id)).toBe(true);
    expect(await revokeInvite(pool, org, revoked.id)).toBe(false);
    expect(await findInvite(pool, revoked.token)).toBeNull();

    const first = await createInvite(pool, { orgId: org, email: address, role: 'member', invitedBy: null });
    const second = await createInvite(pool, { orgId: org, email: address, role: 'admin', invitedBy: null });
    expect(await findInvite(pool, first.token)).toBeNull();
    expect((await findInvite(pool, second.token))?.role).toBe('admin');
  });

  it('expires seven days after it is made', async () => {
    const org = await createOrg(pool, 'acc-invites-ttl');
    const now = Date.parse('2026-12-02T10:00:00Z');
    const invite = await createInvite(pool, { orgId: org, email: email(), role: 'member', invitedBy: null }, now);
    expect(invite.expiresAt).toBe('2026-12-09T10:00:00.000Z');
  });
});

describe('password links', () => {
  it('sets a password once, bumping token_version, and lasts 24 hours', async () => {
    const org = await createOrg(pool, 'acc-links');
    const u = await createUser(pool, { email: email(), name: '', passwordHash: null });
    await makeOwner(pool, u.id, org);
    const now = Date.now();
    const link = await createPasswordLink(pool, { userId: u.id, orgId: org, createdBy: null }, now);
    expect(Date.parse(link.expiresAt) - now).toBe(86_400_000);
    expect(await findPasswordLink(pool, link.token)).toMatchObject({ userId: u.id, orgId: org, teamName: 'acc-links' });

    expect(await consumePasswordLink(pool, link.token, { passwordHash: 'scrypt$new', name: 'Olive' })).toEqual({ userId: u.id, orgId: org });
    expect(await getUser(pool, u.id)).toMatchObject({ name: 'Olive', passwordHash: 'scrypt$new', tokenVersion: 1 });
    expect(await consumePasswordLink(pool, link.token, { passwordHash: 'scrypt$again' })).toBeNull();
  });

  it('a newer link kills the older one', async () => {
    const org = await createOrg(pool, 'acc-links-newer');
    const u = await newUser();
    await addMembership(pool, { userId: u.id, orgId: org, role: 'member' });
    const older = await createPasswordLink(pool, { userId: u.id, orgId: org, createdBy: null });
    await createPasswordLink(pool, { userId: u.id, orgId: org, createdBy: null });
    expect(await findPasswordLink(pool, older.token)).toBeNull();
  });
});

describe('teams', () => {
  it('reads and renames a team', async () => {
    const org = await createOrg(pool, 'acc-rename');
    expect(await getOrgName(pool, org)).toBe('acc-rename');
    expect(await renameOrg(pool, org, 'Acme')).toBe(true);
    expect(await getOrgName(pool, org)).toBe('Acme');
    expect(await getOrgName(pool, randomUUID())).toBeNull();
  });
});
