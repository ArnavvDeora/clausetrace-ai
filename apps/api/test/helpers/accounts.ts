import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import { signJwt } from '../../src/auth/jwt.js';
import { hashPassword } from '../../src/auth/password.js';
import type { Role } from '../../src/auth/roles.js';
import { addMembership, createUser } from '../../src/db/accounts.js';

export const TEST_SECRET = 'a-test-secret-that-is-long-enough';
export const TEST_PASSWORD = 'correct-horse-battery';

/** What /api/auth/login issues, for a user whose token_version is `tv`. */
export function userToken(orgId: string, userId: string, role: Role, tv = 0, secret = TEST_SECRET): string {
  return signJwt({ org: orgId, sub: userId, role, tv, kind: 'user' }, secret, 3600);
}

export interface TestMember {
  userId: string;
  email: string;
  password: string;
  token: string;
}

/** A real user with a real password and a membership; later stages build on this. */
export async function makeMember(
  pool: Pool,
  orgId: string,
  role: Role,
  opts: { email?: string; name?: string; password?: string } = {},
): Promise<TestMember> {
  const email = opts.email ?? `${role}-${randomUUID()}@test.local`;
  const password = opts.password ?? TEST_PASSWORD;
  const user = await createUser(pool, { email, name: opts.name ?? `Test ${role}`, passwordHash: await hashPassword(password) });
  await addMembership(pool, { userId: user.id, orgId, role });
  return { userId: user.id, email, password, token: userToken(orgId, user.id, role) };
}
