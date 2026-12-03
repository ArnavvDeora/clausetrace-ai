import { createHmac, timingSafeEqual } from 'node:crypto';

export interface Claims {
  /** The tenant. Every org-scoped read and write is keyed to this (§6). */
  org: string;
  /** A user id for `kind: 'user'`; 'link' for a legacy viewer link; free text for a service. */
  sub?: string;
  exp?: number;
  /**
   * `service` is the bot: it opens meetings and mints links. `viewer` without `kind` is a
   * legacy dashboard link. With `kind: 'user'` it is the account's role at sign-in —
   * informational only: the api reads the current role from the database.
   * Absent means service, so tokens minted before roles keep working.
   */
  role?: 'service' | 'viewer' | 'owner' | 'admin' | 'member';
  /** users.token_version at sign-in; a password change bumps it and ends the session. */
  tv?: number;
  kind?: 'user';
}

export type VerifyResult =
  | { ok: true; claims: Claims }
  | { ok: false; reason: 'malformed' | 'bad_alg' | 'bad_signature' | 'expired' | 'no_org' };

const ALG = 'HS256';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const encode = (value: unknown): string =>
  Buffer.from(JSON.stringify(value)).toString('base64url');

const sign = (data: string, secret: string): string =>
  createHmac('sha256', secret).update(data).digest('base64url');

/** Used by the login endpoint and by tests. Supabase issues the same shape. */
export function signJwt(claims: Claims, secret: string, ttlSeconds: number): string {
  const header = encode({ alg: ALG, typ: 'JWT' });
  const payload = encode({ ...claims, exp: Math.floor(Date.now() / 1000) + ttlSeconds });
  return `${header}.${payload}.${sign(`${header}.${payload}`, secret)}`;
}

/**
 * HS256 only, and the algorithm is checked before anything else. `alg: none` is the
 * classic JWT hole — a token that declares it needs no signature — and a verifier
 * that reads the header's opinion of which algorithm to use has already lost.
 */
export function verifyJwt(token: string, secret: string): VerifyResult {
  const parts = token.split('.');
  if (parts.length !== 3) return { ok: false, reason: 'malformed' };

  const [header, payload, signature] = parts as [string, string, string];

  let decodedHeader: unknown;
  let decodedPayload: unknown;
  try {
    decodedHeader = JSON.parse(Buffer.from(header, 'base64url').toString('utf8'));
    decodedPayload = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
  } catch {
    return { ok: false, reason: 'malformed' };
  }

  if ((decodedHeader as { alg?: unknown })?.alg !== ALG) return { ok: false, reason: 'bad_alg' };

  const expected = Buffer.from(sign(`${header}.${payload}`, secret));
  const actual = Buffer.from(signature);
  // Length is compared first because timingSafeEqual throws on a mismatch, and the
  // length of a signature is not a secret.
  if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) {
    return { ok: false, reason: 'bad_signature' };
  }

  const claims = decodedPayload as Claims;
  if (typeof claims?.exp === 'number' && claims.exp < Math.floor(Date.now() / 1000)) {
    return { ok: false, reason: 'expired' };
  }
  if (typeof claims?.org !== 'string' || !UUID.test(claims.org)) {
    return { ok: false, reason: 'no_org' };
  }

  return { ok: true, claims };
}
