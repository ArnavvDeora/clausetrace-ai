import type { Express, Request, Response } from 'express';
import type { Pool } from 'pg';
import { z } from 'zod';
import { signJwt } from '../auth/jwt.js';
import { hashPassword, passwordProblem, verifyPassword } from '../auth/password.js';
import { createRateLimiter, LOGIN_LIMIT, LOGIN_WINDOW_MS, type RateLimiter } from '../auth/rate-limit.js';
import { principalOf, type Principal, type Role } from '../auth/roles.js';
import type { Authenticator } from '../auth/session.js';
import {
  findUserByEmail,
  firstMembership,
  getMembershipAuth,
  getOrgName,
  getUser,
  setMemberAliases,
  setPassword,
  setUserName,
} from '../db/accounts.js';

export const SESSION_TTL_SECONDS = 7 * 24 * 60 * 60;
/** One message for every failure: which part was wrong is what a guesser wants to know. */
export const LOGIN_FAILED = 'That email and password do not match an account.';
export const TOO_MANY = 'Too many attempts. Wait a minute and try again.';

export interface AccountRouteDeps {
  pool: Pool;
  /** Empty when auth is off: nothing can be signed, so account endpoints answer 501. */
  secret: string;
  authenticator: Authenticator | null;
  /** Base of invite and set-password links. */
  webUrl: string;
  loginLimiter?: RateLimiter;
  /** A member was removed: their sockets for that team are closed. */
  onMemberRemoved?: (userId: string, orgId: string) => void;
}

export interface MeBody {
  user: { id: string; email: string; name: string };
  team: { id: string; name: string };
  role: Role;
  aliases: string[];
}

export interface SessionBody extends MeBody {
  token: string;
}

async function loadSession(pool: Pool, userId: string, orgId: string): Promise<{ me: MeBody; tokenVersion: number } | null> {
  const [user, auth, teamName] = await Promise.all([
    getUser(pool, userId),
    getMembershipAuth(pool, userId, orgId),
    getOrgName(pool, orgId),
  ]);
  if (user === null || auth === null || teamName === null || user.disabledAt !== null) return null;
  return {
    me: {
      user: { id: user.id, email: user.email, name: user.name },
      team: { id: orgId, name: teamName },
      role: auth.role,
      aliases: auth.aliases,
    },
    tokenVersion: auth.tokenVersion,
  };
}

export async function meBody(pool: Pool, userId: string, orgId: string): Promise<MeBody | null> {
  return (await loadSession(pool, userId, orgId))?.me ?? null;
}

/** The token and profile every sign-in path returns: login, accept invite, set password. */
export async function issueSession(pool: Pool, secret: string, userId: string, orgId: string): Promise<SessionBody | null> {
  const session = await loadSession(pool, userId, orgId);
  if (session === null) return null;
  const token = signJwt(
    { org: orgId, sub: userId, role: session.me.role, tv: session.tokenVersion, kind: 'user' },
    secret,
    SESSION_TTL_SECONDS,
  );
  return { token, ...session.me };
}

/** The signed-in person, or a 403 for a service token or a legacy link. */
export function accountOf(req: Request, res: Response): (Principal & { userId: string }) | null {
  const p = principalOf(req);
  if (p === null || p.kind !== 'user' || p.userId === null) {
    res.status(403).json({ error: 'not_an_account', reason: 'Sign in with your account to do this.' });
    return null;
  }
  return { ...p, userId: p.userId };
}

/** A failed handler is logged by route and message only: never the body, a token, a password or a hash. */
export function failed(res: Response, status: number, error: string, route: string) {
  return (err: unknown): void => {
    console.error(JSON.stringify({ msg: `${route} failed`, error: err instanceof Error ? err.message : 'unknown' }));
    if (!res.headersSent) res.status(status).json({ error });
  };
}

export function limiterOf(deps: AccountRouteDeps): RateLimiter {
  return (deps.loginLimiter ??= createRateLimiter({ limit: LOGIN_LIMIT, windowMs: LOGIN_WINDOW_MS }));
}

const LoginSchema = z.object({
  email: z.string().trim().min(3).max(320),
  password: z.string().min(1).max(1000),
  orgId: z.string().uuid().optional(),
});

/** Mounted before the token check: signing in is how a person gets a token. */
export function mountPublicAccountRoutes(app: Express, deps: AccountRouteDeps): void {
  const limiter = limiterOf(deps);
  // Hashed once, lazily: an unknown email costs a login the same scrypt as a known one.
  let dummy: Promise<string> | null = null;
  const dummyHash = (): Promise<string> => (dummy ??= hashPassword('not-a-real-password'));

  app.get('/api/auth/status', (_req, res) => {
    res.json({ accounts: deps.secret !== '' });
  });

  app.post('/api/auth/login', (req, res) => {
    if (deps.secret === '') {
      res.status(501).json({ error: 'auth_not_configured' });
      return;
    }
    const parsed = LoginSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'invalid_body' });
      return;
    }
    const { email, password, orgId } = parsed.data;
    if (!limiter.hit(`${req.ip ?? ''}|${email.toLowerCase()}`)) {
      res.status(429).json({ error: 'too_many_attempts', message: TOO_MANY });
      return;
    }
    void (async () => {
      const user = await findUserByEmail(deps.pool, email);
      const hash = user?.passwordHash ?? null;
      const matches = await verifyPassword(password, hash ?? (await dummyHash()));
      let session: SessionBody | null = null;
      if (user !== null && hash !== null && user.disabledAt === null && matches) {
        const target = orgId ?? (await firstMembership(deps.pool, user.id))?.orgId ?? null;
        if (target !== null) session = await issueSession(deps.pool, deps.secret, user.id, target);
      }
      if (session === null) {
        res.status(401).json({ error: 'invalid_credentials', message: LOGIN_FAILED });
        return;
      }
      res.json(session);
    })().catch(failed(res, 500, 'login_failed', 'login'));
  });
}

const ProfileSchema = z
  .object({
    name: z.string().trim().min(1).max(100).optional(),
    aliases: z.array(z.string().trim().min(1).max(80)).max(20).optional(),
  })
  .refine((b) => b.name !== undefined || b.aliases !== undefined);

const PasswordSchema = z.object({ current: z.string().min(1).max(1000), next: z.string().max(1000) });

/** Mounted after the token check. */
export function mountAccountRoutes(app: Express, deps: AccountRouteDeps): void {
  if (deps.secret === '') {
    app.use(['/api/auth', '/api/me', '/api/invites', '/api/members', '/api/team'], (_req, res) => {
      res.status(501).json({ error: 'auth_not_configured' });
    });
    return;
  }

  app.get('/api/auth/me', (req, res) => {
    const who = accountOf(req, res);
    if (who === null) return;
    void meBody(deps.pool, who.userId, who.orgId)
      .then((me) => (me === null ? res.status(401).json({ error: 'unauthorized' }) : res.json(me)))
      .catch(failed(res, 500, 'read_failed', 'me'));
  });

  app.patch('/api/me', (req, res) => {
    const who = accountOf(req, res);
    if (who === null) return;
    const parsed = ProfileSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'invalid_body' });
      return;
    }
    void (async () => {
      if (parsed.data.name !== undefined) await setUserName(deps.pool, who.userId, parsed.data.name);
      if (parsed.data.aliases !== undefined) await setMemberAliases(deps.pool, who.orgId, who.userId, parsed.data.aliases);
      deps.authenticator?.invalidateUser(who.userId);
      res.json(await meBody(deps.pool, who.userId, who.orgId));
    })().catch(failed(res, 500, 'update_failed', 'profile update'));
  });

  app.post('/api/me/password', (req, res) => {
    const who = accountOf(req, res);
    if (who === null) return;
    const parsed = PasswordSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'invalid_body' });
      return;
    }
    const problem = passwordProblem(parsed.data.next);
    if (problem !== null) {
      res.status(400).json({ error: 'weak_password', message: problem });
      return;
    }
    // Wrong guesses at the current password are throttled like logins: a stolen token must not brute-force it.
    if (!limiterOf(deps).hit(`pw:${who.userId}`)) {
      res.status(429).json({ error: 'too_many_attempts', message: TOO_MANY });
      return;
    }
    void (async () => {
      const user = await getUser(deps.pool, who.userId);
      if (user === null || user.passwordHash === null || !(await verifyPassword(parsed.data.current, user.passwordHash))) {
        // 403, not 401: a mistyped current password must not sign the person out.
        res.status(403).json({ error: 'wrong_password', message: 'Your current password is not right.' });
        return;
      }
      await setPassword(deps.pool, who.userId, await hashPassword(parsed.data.next));
      deps.authenticator?.invalidateUser(who.userId);
      // token_version moved on, so the caller's token is dead: hand them its successor.
      const session = await issueSession(deps.pool, deps.secret, who.userId, who.orgId);
      if (session === null) {
        // The person or their membership vanished meanwhile; the password stays changed and the old token is revoked.
        res.status(401).json({ error: 'unauthorized' });
        return;
      }
      res.json({ token: session.token });
    })().catch(failed(res, 500, 'password_failed', 'password change'));
  });
}
