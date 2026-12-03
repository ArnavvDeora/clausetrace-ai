import type { Pool, PoolClient } from 'pg';
import type { InvitableRole, Role } from '../auth/roles.js';
import { createOneTimeToken, hashToken, INVITE_TTL_MS, PASSWORD_LINK_TTL_MS } from '../auth/tokens.js';

export type Db = Pool | PoolClient;

export interface UserRow {
  id: string;
  email: string;
  name: string;
  passwordHash: string | null;
  tokenVersion: number;
  disabledAt: string | null;
  createdAt: string;
}

export interface MemberRow {
  userId: string;
  orgId: string;
  email: string;
  name: string;
  role: Role;
  aliases: string[];
  joinedAt: string;
}

/** Everything a request needs to be let in, read on every uncached request. */
export interface MembershipAuth {
  tokenVersion: number;
  disabledAt: string | null;
  role: Role;
  aliases: string[];
}

export interface PendingInvite {
  id: string;
  email: string;
  role: InvitableRole;
  invitedBy: string | null;
  createdAt: string;
  expiresAt: string;
}

export interface InviteInfo {
  id: string;
  orgId: string;
  teamName: string;
  email: string;
  role: InvitableRole;
  expiresAt: string;
}

export interface PasswordLinkInfo {
  id: string;
  userId: string;
  orgId: string;
  teamName: string;
  email: string;
  name: string;
  expiresAt: string;
}

export type MemberChange = 'ok' | 'not_found' | 'last_owner' | 'forbidden';

const iso = (d: Date | null): string | null => (d === null ? null : new Date(d).toISOString());

interface RawUser {
  id: string;
  email: string;
  name: string;
  password_hash: string | null;
  token_version: number;
  disabled_at: Date | null;
  created_at: Date;
}
const USER = 'id, email::text as email, name, password_hash, token_version, disabled_at, created_at';
const toUser = (r: RawUser): UserRow => ({
  id: r.id,
  email: r.email,
  name: r.name,
  passwordHash: r.password_hash,
  tokenVersion: r.token_version,
  disabledAt: iso(r.disabled_at),
  createdAt: iso(r.created_at)!,
});

interface RawMember {
  user_id: string;
  org_id: string;
  email: string;
  name: string;
  role: Role;
  aliases: string[];
  joined_at: Date;
}
const MEMBER = 'm.user_id, m.org_id, u.email::text as email, u.name, m.role::text as role, m.aliases, m.joined_at';
const toMember = (r: RawMember): MemberRow => ({
  userId: r.user_id,
  orgId: r.org_id,
  email: r.email,
  name: r.name,
  role: r.role,
  aliases: r.aliases,
  joinedAt: iso(r.joined_at)!,
});

/** Trimmed, de-duplicated without regard to case, at most 20 of at most 80 characters. */
export function normaliseAliases(aliases: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of aliases) {
    const alias = raw.trim().slice(0, 80);
    const key = alias.toLowerCase();
    if (alias === '' || seen.has(key)) continue;
    seen.add(key);
    out.push(alias);
    if (out.length === 20) break;
  }
  return out;
}

async function inTransaction<T>(pool: Pool, fn: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('begin');
    const result = await fn(client);
    await client.query('commit');
    return result;
  } catch (err) {
    await client.query('rollback').catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

export async function createUser(
  db: Db,
  input: { email: string; name: string; passwordHash: string | null },
): Promise<UserRow> {
  const { rows } = await db.query<RawUser>(
    `insert into users (email, name, password_hash) values ($1, $2, $3) returning ${USER}`,
    [input.email.trim(), input.name.trim(), input.passwordHash],
  );
  return toUser(rows[0]!);
}

export async function findUserByEmail(db: Db, email: string): Promise<UserRow | null> {
  const { rows } = await db.query<RawUser>(`select ${USER} from users where email = $1`, [email.trim()]);
  return rows[0] ? toUser(rows[0]) : null;
}

export async function getUser(db: Db, id: string): Promise<UserRow | null> {
  const { rows } = await db.query<RawUser>(`select ${USER} from users where id = $1`, [id]);
  return rows[0] ? toUser(rows[0]) : null;
}

/** Replaces the password and bumps token_version, which ends every existing session. */
export async function setPassword(db: Db, userId: string, passwordHash: string): Promise<number> {
  const { rows } = await db.query<{ token_version: number }>(
    'update users set password_hash = $2, token_version = token_version + 1 where id = $1 returning token_version',
    [userId, passwordHash],
  );
  return rows[0]!.token_version;
}

export async function setUserName(db: Db, userId: string, name: string): Promise<void> {
  await db.query('update users set name = $2 where id = $1', [userId, name.trim()]);
}

/** False when the person is already in the team: their role is not changed here. */
export async function addMembership(db: Db, input: { userId: string; orgId: string; role: Role }): Promise<boolean> {
  const res = await db.query(
    'insert into memberships (user_id, org_id, role) values ($1, $2, $3) on conflict (user_id, org_id) do nothing',
    [input.userId, input.orgId, input.role],
  );
  return (res.rowCount ?? 0) > 0;
}

/** Promotion only, so it can never break the last-Owner invariant. */
export async function makeOwner(db: Db, userId: string, orgId: string): Promise<void> {
  await db.query(
    `insert into memberships (user_id, org_id, role) values ($1, $2, 'owner')
       on conflict (user_id, org_id) do update set role = 'owner'`,
    [userId, orgId],
  );
}

export async function getMembershipAuth(db: Db, userId: string, orgId: string): Promise<MembershipAuth | null> {
  const { rows } = await db.query<{ token_version: number; disabled_at: Date | null; role: Role; aliases: string[] }>(
    `select u.token_version, u.disabled_at, m.role::text as role, m.aliases
       from memberships m join users u on u.id = m.user_id
      where m.user_id = $1 and m.org_id = $2`,
    [userId, orgId],
  );
  const r = rows[0];
  return r ? { tokenVersion: r.token_version, disabledAt: iso(r.disabled_at), role: r.role, aliases: r.aliases } : null;
}

/** The team a login lands in when it names none: the one joined first. */
export async function firstMembership(db: Db, userId: string): Promise<{ orgId: string; role: Role } | null> {
  const { rows } = await db.query<{ org_id: string; role: Role }>(
    'select org_id, role::text as role from memberships where user_id = $1 order by joined_at, org_id limit 1',
    [userId],
  );
  return rows[0] ? { orgId: rows[0].org_id, role: rows[0].role } : null;
}

export async function listMembers(db: Db, orgId: string): Promise<MemberRow[]> {
  const { rows } = await db.query<RawMember>(
    `select ${MEMBER} from memberships m join users u on u.id = m.user_id where m.org_id = $1 order by m.joined_at, u.email`,
    [orgId],
  );
  return rows.map(toMember);
}

export async function getMember(db: Db, orgId: string, userId: string): Promise<MemberRow | null> {
  const { rows } = await db.query<RawMember>(
    `select ${MEMBER} from memberships m join users u on u.id = m.user_id where m.org_id = $1 and m.user_id = $2`,
    [orgId, userId],
  );
  return rows[0] ? toMember(rows[0]) : null;
}

export async function setMemberAliases(db: Db, orgId: string, userId: string, aliases: string[]): Promise<MemberRow | null> {
  await db.query('update memberships set aliases = $3 where org_id = $1 and user_id = $2', [
    orgId,
    userId,
    normaliseAliases(aliases),
  ]);
  return getMember(db, orgId, userId);
}

/** Locks the team's Owner rows, so two Owners demoting each other at once cannot leave none. */
async function lockOwners(client: PoolClient, orgId: string): Promise<string[]> {
  const { rows } = await client.query<{ user_id: string }>(
    `select user_id from memberships where org_id = $1 and role = 'owner' order by user_id for update`,
    [orgId],
  );
  return rows.map((r) => r.user_id);
}

async function lockedRole(client: PoolClient, orgId: string, userId: string): Promise<Role | null> {
  const { rows } = await client.query<{ role: Role }>(
    'select role::text as role from memberships where org_id = $1 and user_id = $2 for update',
    [orgId, userId],
  );
  return rows[0]?.role ?? null;
}

/** `actor` is the caller's role: only an Owner may touch an Owner, checked against the locked row. */
export async function changeMemberRole(
  pool: Pool,
  orgId: string,
  userId: string,
  role: Role,
  actor: Role | 'service',
): Promise<MemberChange> {
  return inTransaction(pool, async (client) => {
    const owners = await lockOwners(client, orgId);
    const current = await lockedRole(client, orgId, userId);
    if (current === null) return 'not_found';
    if ((current === 'owner' || role === 'owner') && current !== role && actor !== 'owner') return 'forbidden';
    if (current === 'owner' && role !== 'owner' && owners.length <= 1) return 'last_owner';
    await client.query('update memberships set role = $3 where org_id = $1 and user_id = $2', [orgId, userId, role]);
    return 'ok';
  });
}

export async function removeMember(pool: Pool, orgId: string, userId: string, actor: Role | 'service'): Promise<MemberChange> {
  return inTransaction(pool, async (client) => {
    const owners = await lockOwners(client, orgId);
    const current = await lockedRole(client, orgId, userId);
    if (current === null) return 'not_found';
    if (current === 'owner' && actor !== 'owner') return 'forbidden';
    if (current === 'owner' && owners.length <= 1) return 'last_owner';
    await client.query('delete from memberships where org_id = $1 and user_id = $2', [orgId, userId]);
    // A reset link made for this team must not outlive the membership.
    await client.query('update password_links set used_at = now() where user_id = $1 and org_id = $2 and used_at is null', [
      userId,
      orgId,
    ]);
    return 'ok';
  });
}

export async function countMemberships(db: Db, userId: string): Promise<number> {
  const { rows } = await db.query<{ n: string }>('select count(*)::text as n from memberships where user_id = $1', [userId]);
  return Number(rows[0]!.n);
}

export async function getOrgName(db: Db, orgId: string): Promise<string | null> {
  const { rows } = await db.query<{ name: string }>('select name from orgs where id = $1', [orgId]);
  return rows[0]?.name ?? null;
}

export async function renameOrg(db: Db, orgId: string, name: string): Promise<boolean> {
  const res = await db.query('update orgs set name = $2 where id = $1', [orgId, name.trim()]);
  return (res.rowCount ?? 0) > 0;
}

/** A newer invite for the same person replaces the older one, so only one link works. */
export async function createInvite(
  pool: Pool,
  input: { orgId: string; email: string; role: InvitableRole; invitedBy: string | null },
  now: number = Date.now(),
): Promise<{ id: string; token: string; expiresAt: string }> {
  const email = input.email.trim();
  const { token, tokenHash } = createOneTimeToken();
  const expiresAt = new Date(now + INVITE_TTL_MS);
  // One transaction: a failed insert must not leave the old link revoked.
  const id = await inTransaction(pool, async (client) => {
    await client.query(
      `update invites set revoked_at = now()
        where org_id = $1 and email = $2 and accepted_at is null and revoked_at is null`,
      [input.orgId, email],
    );
    const { rows } = await client.query<{ id: string }>(
      `insert into invites (org_id, email, role, token_hash, invited_by, expires_at)
       values ($1, $2, $3, $4, $5, $6) returning id`,
      [input.orgId, email, input.role, tokenHash, input.invitedBy, expiresAt],
    );
    return rows[0]!.id;
  });
  return { id, token, expiresAt: expiresAt.toISOString() };
}

export async function listPendingInvites(db: Db, orgId: string): Promise<PendingInvite[]> {
  const { rows } = await db.query<{
    id: string;
    email: string;
    role: InvitableRole;
    invited_by: string | null;
    created_at: Date;
    expires_at: Date;
  }>(
    `select i.id, i.email::text as email, i.role::text as role, nullif(u.name, '') as invited_by, i.created_at, i.expires_at
       from invites i left join users u on u.id = i.invited_by
      where i.org_id = $1 and i.accepted_at is null and i.revoked_at is null and i.expires_at > now()
      order by i.created_at desc`,
    [orgId],
  );
  return rows.map((r) => ({
    id: r.id,
    email: r.email,
    role: r.role,
    invitedBy: r.invited_by,
    createdAt: iso(r.created_at)!,
    expiresAt: iso(r.expires_at)!,
  }));
}

export async function revokeInvite(db: Db, orgId: string, id: string): Promise<boolean> {
  const res = await db.query(
    `update invites set revoked_at = now()
      where id = $2 and org_id = $1 and accepted_at is null and revoked_at is null`,
    [orgId, id],
  );
  return (res.rowCount ?? 0) > 0;
}

/** Only a live invite: unexpired, unclaimed, unrevoked. Anything else reads as gone. */
export async function findInvite(db: Db, token: string): Promise<InviteInfo | null> {
  const { rows } = await db.query<{
    id: string;
    org_id: string;
    team_name: string;
    email: string;
    role: InvitableRole;
    expires_at: Date;
  }>(
    `select i.id, i.org_id, o.name as team_name, i.email::text as email, i.role::text as role, i.expires_at
       from invites i join orgs o on o.id = i.org_id
      where i.token_hash = $1 and i.accepted_at is null and i.revoked_at is null and i.expires_at > now()`,
    [hashToken(token)],
  );
  const r = rows[0];
  return r
    ? { id: r.id, orgId: r.org_id, teamName: r.team_name, email: r.email, role: r.role, expiresAt: iso(r.expires_at)! }
    : null;
}

/**
 * Uses the invite exactly once: the row is locked and re-checked inside the
 * transaction, so two clicks on the same link cannot both join.
 */
export async function claimInvite(
  pool: Pool,
  inviteId: string,
  who: { userId: string } | { name: string; passwordHash: string },
): Promise<{ userId: string; orgId: string } | null> {
  return inTransaction(pool, async (client) => {
    const { rows } = await client.query<{ org_id: string; email: string; role: InvitableRole }>(
      `select org_id, email::text as email, role::text as role from invites
        where id = $1 and accepted_at is null and revoked_at is null and expires_at > now()
        for update`,
      [inviteId],
    );
    const invite = rows[0];
    if (!invite) return null;
    const userId =
      'userId' in who
        ? who.userId
        : (await createUser(client, { email: invite.email, name: who.name, passwordHash: who.passwordHash })).id;
    await addMembership(client, { userId, orgId: invite.org_id, role: invite.role });
    // A reset link was made for a one-team account; now there are two, and it would unlock both.
    if ('userId' in who) await client.query('update password_links set used_at = now() where user_id = $1 and used_at is null', [userId]);
    await client.query('update invites set accepted_at = now() where id = $1', [inviteId]);
    return { userId, orgId: invite.org_id };
  });
}

/** A newer link for the same person kills the older ones. */
export async function createPasswordLink(
  pool: Pool,
  input: { userId: string; orgId: string; createdBy: string | null },
  now: number = Date.now(),
): Promise<{ token: string; expiresAt: string }> {
  const { token, tokenHash } = createOneTimeToken();
  const expiresAt = new Date(now + PASSWORD_LINK_TTL_MS);
  await inTransaction(pool, async (client) => {
    await client.query('update password_links set used_at = now() where user_id = $1 and used_at is null', [input.userId]);
    await client.query(
      'insert into password_links (user_id, org_id, token_hash, created_by, expires_at) values ($1, $2, $3, $4, $5)',
      [input.userId, input.orgId, tokenHash, input.createdBy, expiresAt],
    );
  });
  return { token, expiresAt: expiresAt.toISOString() };
}

export async function findPasswordLink(db: Db, token: string): Promise<PasswordLinkInfo | null> {
  const { rows } = await db.query<{
    id: string;
    user_id: string;
    org_id: string;
    team_name: string;
    email: string;
    name: string;
    expires_at: Date;
  }>(
    `select p.id, p.user_id, p.org_id, o.name as team_name, u.email::text as email, u.name, p.expires_at
       from password_links p join users u on u.id = p.user_id join orgs o on o.id = p.org_id
      where p.token_hash = $1 and p.used_at is null and p.expires_at > now()`,
    [hashToken(token)],
  );
  const r = rows[0];
  return r
    ? { id: r.id, userId: r.user_id, orgId: r.org_id, teamName: r.team_name, email: r.email, name: r.name, expiresAt: iso(r.expires_at)! }
    : null;
}

export async function consumePasswordLink(
  pool: Pool,
  token: string,
  input: { passwordHash: string; name?: string },
): Promise<{ userId: string; orgId: string } | null> {
  return inTransaction(pool, async (client) => {
    const { rows } = await client.query<{ id: string; user_id: string; org_id: string }>(
      `select id, user_id, org_id from password_links
        where token_hash = $1 and used_at is null and expires_at > now()
          and exists (select 1 from memberships m where m.user_id = password_links.user_id and m.org_id = password_links.org_id)
          and (select count(*) from memberships m2 where m2.user_id = password_links.user_id) = 1
        for update`,
      [hashToken(token)],
    );
    const link = rows[0];
    if (!link) return null;
    await setPassword(client, link.user_id, input.passwordHash);
    if (input.name !== undefined && input.name.trim() !== '') await setUserName(client, link.user_id, input.name);
    await client.query('update password_links set used_at = now() where id = $1', [link.id]);
    return { userId: link.user_id, orgId: link.org_id };
  });
}
