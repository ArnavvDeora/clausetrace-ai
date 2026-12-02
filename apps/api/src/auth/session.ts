import type { Pool } from 'pg';
import { verifyJwt } from './jwt.js';
import type { Principal } from './roles.js';
import { getMembershipAuth, type MembershipAuth } from '../db/accounts.js';

/** The spec's ceiling: without an invalidation, a change reaches a request within this long. */
export const MEMBERSHIP_CACHE_MS = 30_000;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type AuthResult = { ok: true; principal: Principal } | { ok: false; reason: string };

export interface Authenticator {
  authenticate(token: string): Promise<AuthResult>;
  /** Called on role change, removal and password change, so the next request re-reads the database. */
  invalidateUser(userId: string): void;
}

export interface AuthenticatorOptions {
  secret: string;
  /** Absent: no account can be checked, so account tokens are refused. */
  pool?: Pool;
  /** AUTH_ALLOW_LINKS: legacy `#t=` viewer links work only while true. */
  allowLinks: boolean;
  cacheMs?: number;
  now?: () => number;
}

/**
 * One check for both doors — the HTTP middleware and the socket handshake — so a
 * person removed from a team is refused by both from the same cache.
 */
export function createAuthenticator(opts: AuthenticatorOptions): Authenticator {
  const cacheMs = Math.min(opts.cacheMs ?? MEMBERSHIP_CACHE_MS, MEMBERSHIP_CACHE_MS);
  const now = opts.now ?? Date.now;
  const cache = new Map<string, { auth: MembershipAuth; at: number }>();

  async function membership(userId: string, orgId: string): Promise<MembershipAuth | null> {
    const key = `${userId}:${orgId}`;
    const hit = cache.get(key);
    if (hit !== undefined && now() - hit.at < cacheMs) return hit.auth;
    cache.delete(key);
    if (opts.pool === undefined) return null;
    const auth = await getMembershipAuth(opts.pool, userId, orgId);
    if (auth !== null) cache.set(key, { auth, at: now() });
    return auth;
  }

  return {
    async authenticate(token) {
      const result = verifyJwt(token, opts.secret);
      if (!result.ok) return { ok: false, reason: result.reason };
      const claims = result.claims;

      if (claims.kind === 'user') {
        if (typeof claims.sub !== 'string' || !UUID.test(claims.sub)) return { ok: false, reason: 'bad_subject' };
        const m = await membership(claims.sub, claims.org);
        if (m === null) return { ok: false, reason: 'not_a_member' };
        if (m.disabledAt !== null) return { ok: false, reason: 'disabled' };
        if (m.tokenVersion !== claims.tv) return { ok: false, reason: 'revoked' };
        return { ok: true, principal: { kind: 'user', orgId: claims.org, role: m.role, userId: claims.sub } };
      }

      if (claims.role === 'viewer') {
        if (!opts.allowLinks) return { ok: false, reason: 'links_disabled' };
        // A legacy link could do everything in the room except mint links; it keeps
        // exactly that while the move to accounts is under way.
        return { ok: true, principal: { kind: 'link', orgId: claims.org, role: 'member', userId: null } };
      }

      if (claims.role === undefined || claims.role === 'service') {
        return { ok: true, principal: { kind: 'service', orgId: claims.org, role: 'service', userId: null } };
      }

      // An account role with no account behind it: never issued by us.
      return { ok: false, reason: 'unknown_role' };
    },

    invalidateUser(userId) {
      for (const key of cache.keys()) if (key.startsWith(`${userId}:`)) cache.delete(key);
    },
  };
}
