import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import { createPool } from '../../src/db/pool.js';
import { runMigrations } from '../../src/db/migrate.js';
import { createMeeting, createOrg } from '../../src/db/meetings.js';
import { findPasswordLink, getMember } from '../../src/db/accounts.js';
import { createOwner } from '../../src/accounts/create-owner.js';

let pool: Pool;
const BASE = 'https://ct.test';
const tokenOf = (link: string | null): string => (link ?? '').slice(`${BASE}/#reset=`.length);

beforeAll(async () => {
  pool = createPool();
  await runMigrations(pool);
});
afterAll(async () => {
  await pool.end();
});

describe('createOwner', () => {
  it('makes a new team with a password-less Owner and a 24 h set-password link', async () => {
    const email = `owner-${randomUUID()}@test.local`;
    const r = await createOwner(pool, { email, teamName: 'Brand New Team', baseUrl: BASE });
    expect(r).toMatchObject({ teamName: 'Brand New Team', createdOrg: true, createdUser: true });
    expect(r.link?.startsWith(`${BASE}/#reset=`)).toBe(true);
    expect((await getMember(pool, r.orgId, r.userId))?.role).toBe('owner');
    expect(await findPasswordLink(pool, tokenOf(r.link))).toMatchObject({ userId: r.userId, orgId: r.orgId, email });
    const hours = (Date.parse(r.expiresAt ?? '') - Date.now()) / 3_600_000;
    expect(hours).toBeGreaterThan(23.9);
    expect(hours).toBeLessThanOrEqual(24);
  });

  it('with --org keeps the existing team, its meetings and its name', async () => {
    const org = await createOrg(pool, 'discord-team-test');
    const meeting = await createMeeting(pool, { orgId: org, title: 'Before accounts', severity: 'SEV-3' });
    const r = await createOwner(pool, { email: `owner-${randomUUID()}@test.local`, teamName: 'Ignored', orgId: org, baseUrl: BASE });
    expect(r).toMatchObject({ orgId: org, teamName: 'discord-team-test', createdOrg: false });
    const { rows } = await pool.query('select org_id from meetings where id = $1', [meeting]);
    expect(rows[0].org_id).toBe(org);
  });

  it('reuses an existing account for the same email, and gives no link that could never work', async () => {
    const email = `owner-${randomUUID()}@test.local`;
    const first = await createOwner(pool, { email, teamName: 'Team One', baseUrl: BASE });
    const second = await createOwner(pool, { email: email.toUpperCase(), teamName: 'Team Two', baseUrl: BASE });
    expect(second).toMatchObject({ userId: first.userId, createdUser: false, createdOrg: true, link: null, expiresAt: null });
    expect((await getMember(pool, second.orgId, second.userId))?.role).toBe('owner');
    const { rows } = await pool.query('select 1 from password_links where org_id = $1', [second.orgId]);
    expect(rows).toHaveLength(0);
  });

  it('refuses an unknown team id and a bad email', async () => {
    await expect(createOwner(pool, { email: 'a@b.co', teamName: '', orgId: randomUUID(), baseUrl: BASE })).rejects.toThrow(/no team with id/);
    await expect(createOwner(pool, { email: 'a@b.co', teamName: '', orgId: 'not-a-uuid', baseUrl: BASE })).rejects.toThrow(/not a team id/);
    await expect(createOwner(pool, { email: 'not-an-email', teamName: 'T', baseUrl: BASE })).rejects.toThrow(/not an email address/);
  });

  it('refuses a blank team name without making a user or a team', async () => {
    const email = `owner-${randomUUID()}@test.local`;
    await expect(createOwner(pool, { email, teamName: '   ', baseUrl: BASE })).rejects.toThrow(/team name is required/);
    const { rows } = await pool.query('select 1 from users where lower(email) = lower($1)', [email]);
    expect(rows).toHaveLength(0);
  });
});
