import type { Pool } from 'pg';
import { accountLink } from '../auth/tokens.js';
import { createOrg } from '../db/meetings.js';
import {
  countMemberships,
  createPasswordLink,
  createUser,
  findUserByEmail,
  getOrgName,
  makeOwner,
} from '../db/accounts.js';

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface CreateOwnerInput {
  email: string;
  /** Used only when a new team is made; an existing team keeps its name. */
  teamName: string;
  /** An existing org: its meetings, documents and memory stay with it. */
  orgId?: string;
  /** Where the web app is served: the link opens its set-password page. */
  baseUrl: string;
}

export interface CreateOwnerResult {
  orgId: string;
  teamName: string;
  userId: string;
  /**
   * The one-time set-password link, or null when the person belongs to more than one team:
   * a set-password link only works for someone in exactly one team, so they sign in with
   * their existing password instead.
   */
  link: string | null;
  expiresAt: string | null;
  createdOrg: boolean;
  createdUser: boolean;
}

/** The root Owner (spec §1 Root owner): no password yet, a one-time 24 h link to set one. */
export async function createOwner(pool: Pool, input: CreateOwnerInput): Promise<CreateOwnerResult> {
  const email = input.email.trim();
  if (!EMAIL.test(email)) throw new Error(`not an email address: ${email}`);

  let orgId: string;
  let teamName: string;
  const createdOrg = input.orgId === undefined;
  if (input.orgId !== undefined) {
    if (!UUID.test(input.orgId)) throw new Error(`not a team id: ${input.orgId}`);
    const existing = await getOrgName(pool, input.orgId);
    if (existing === null) throw new Error(`no team with id ${input.orgId}`);
    orgId = input.orgId;
    teamName = existing;
  } else {
    teamName = input.teamName.trim();
    if (teamName === '') throw new Error('a team name is required');
  }

  // The user first and the new team last, so a failure leaves at most a password-less account.
  const found = await findUserByEmail(pool, email);
  const user = found ?? (await createUser(pool, { email, name: '', passwordHash: null }));
  if (createdOrg) orgId = await createOrg(pool, teamName);
  try {
    await makeOwner(pool, user.id, orgId!);
    const base = { orgId: orgId!, teamName, userId: user.id, createdOrg, createdUser: found === null };
    if ((await countMemberships(pool, user.id)) !== 1) return { ...base, link: null, expiresAt: null };
    const { token, expiresAt } = await createPasswordLink(pool, { userId: user.id, orgId: orgId!, createdBy: null });
    return { ...base, link: accountLink(input.baseUrl, 'reset', token), expiresAt };
  } catch (err) {
    // Do not leave an empty team behind (nothing else references a team made a moment ago).
    if (createdOrg) await pool.query('delete from orgs where id = $1', [orgId!]).catch(() => undefined);
    throw err;
  }
}
