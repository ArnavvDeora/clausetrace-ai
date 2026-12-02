# Stage 1: Accounts Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A root Owner invites teammates into ClauseTrace by copied links; each person signs in with email and password, has a profile and one of four roles (Owner, Admin, Member, Viewer), and every route and the socket enforce that role, as specified in section "1. Accounts" of `docs/superpowers/specs/2026-12-02-accounts-tasks-context-design.md`.

**Architecture:** Accounts live in the existing api: a new migration (`018_accounts.sql`) adds `users`, `memberships`, `invites` and `password_links`; passwords are hashed with `node:crypto` scrypt; sessions are the existing HS256 JWT with `kind: 'user'` claims. One `Authenticator` (JWT check + membership/`disabled_at`/`token_version` lookup behind a 30 s in-process cache) serves both the Express middleware and the Socket.io handshake, and one `requireRole(min)` helper guards every mutating route. The web app gains a Zustand session store, sign-in / accept-invite / set-password pages, a Team page, a My profile page, role-aware controls and a "This is <member>" action on transcript speakers. The Discord `/clausetrace dashboard` command points at the sign-in page. Role helper (`auth/roles.ts`) and membership data (`db/accounts.ts`) are written to be reused by the later tasks, glossary and meeting-document stages.

**Tech Stack:** TypeScript 5.5, Node 20, Express 4.19, Socket.io 4.7, Postgres 16 + pgvector (citext extension), zod 3.23, React 18.3 + Vite 5 + Tailwind 3 + Zustand 4.5, Vitest 2.1 + supertest 7 + Testing Library, Playwright 1.47.

## Global Constraints

- Passwords are hashed with scrypt from `node:crypto` (per-user salt, parameters stored in the hash string) and compared with `timingSafeEqual`.
- No new auth dependency: no new npm package anywhere in this stage.
- User JWT claims are exactly `org`, `sub` (user id), `role`, `tv` (token_version), `kind: 'user'`, signed by the existing `signJwt`.
- User sessions expire after 7 days (`SESSION_TTL_SECONDS = 604800`).
- Login is rate limited to 5 attempts per minute per IP + email, with one generic failure message for every failure.
- Passwords must be at least 10 characters.
- Invites expire after 7 days.
- Reset and set-password links expire after 24 hours.
- Every invite / set-password token is 32 random bytes, shown once, and stored only as its sha-256.
- `AUTH_ALLOW_LINKS` defaults to off; legacy `#t=` viewer links work only while it is `on`.
- A team always keeps at least one Owner: the last Owner cannot be removed or demoted, checked inside a transaction that locks the Owner rows.
- Service tokens (the worker's `role: 'service'` JWT) keep working unchanged.
- The membership cache lives at most 30 s and is invalidated on role change, removal and password change.
- Every commit message ends with the line `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- Web tests run only from the uppercase drive in PowerShell: `Set-Location E:\clausetrace-ai; pnpm vitest run apps/web/...` (a lowercase `e:` cwd breaks React with a null `useState`).
- Build with `pnpm -r --filter "./packages/*" --filter "./apps/*" build`, never plain `pnpm -r build`.
- Api DB tests need Postgres on localhost:5433: run `docker compose up -d` first.
- Migrations are numbered SQL files in `db\migrations`; the next free number is `018` (checked on all branches: highest is `017_entity_types_call1.sql`).
- Never print or log a secret: no token, password, hash or `AUTH_JWT_SECRET` in logs; the only printed link is the one-time set-password link `create-owner.mjs` exists to print.

---

## File structure

| Path | Action | Single responsibility |
|---|---|---|
| `db/migrations/018_accounts.sql` | create | `citext`, `member_role` enum, `users`, `memberships`, `invites`, `password_links` tables |
| `apps/api/src/auth/password.ts` | create | scrypt `hashPassword` / `verifyPassword`, `passwordProblem` (≥ 10 chars) |
| `apps/api/src/auth/tokens.ts` | create | one-time token generation + sha-256, TTL constants, `accountLink` URL builder |
| `apps/api/src/auth/roles.ts` | create | `Role`, `Principal`, `roleAtLeast`, `checkRole`, `requireRole`, `principalOf` (reused by later stages) |
| `apps/api/src/auth/jwt.ts` | modify | `Claims` gains user roles, `tv`, `kind` |
| `apps/api/src/auth/session.ts` | create | `createAuthenticator`: JWT → `Principal`, membership/tv/disabled check, ≤ 30 s cache, `invalidateUser` |
| `apps/api/src/auth/rate-limit.ts` | create | in-memory sliding-window limiter for login |
| `apps/api/src/auth/socket.ts` | create | `createSocketAuth`: handshake `authenticate` + per-meeting `authorise` for the gateway |
| `apps/api/src/db/accounts.ts` | create | every SQL statement for users, memberships, invites, password links, team rename |
| `apps/api/src/routes/accounts.ts` | create | session endpoints: `/api/auth/status`, `/api/auth/login`, `/api/auth/me`, `/api/me`, `/api/me/password`; `issueSession`, `accountOf` |
| `apps/api/src/routes/team.ts` | create | invites, password links, members, reset links, team rename endpoints |
| `apps/api/src/routes/documents.ts` | modify | upload/delete guarded by a `requireWrite` handler |
| `apps/api/src/server.ts` | modify | async auth middleware via `Authenticator`, `requireRole` on every mutating route, `AUTH_ALLOW_LINKS` gate, account route mounting, `trust proxy` |
| `apps/api/src/socket/gateway.ts` | modify | handshake `authenticate`, Member check on `meeting:setState`, `disconnectUser` |
| `apps/api/src/index.ts` | modify | one shared `Authenticator` for server and gateway; removal disconnects sockets |
| `apps/api/src/accounts/create-owner.ts` | create | `createOwner()`: org create/reuse, Owner membership, set-password link |
| `scripts/create-owner.mjs` | create | CLI wrapper around the built `createOwner` |
| `docs/deploy.md` | modify | back-up-before-update step, deploy-day steps for accounts, new login description |
| `apps/api/test/helpers/accounts.ts` | create | `TEST_SECRET`, `userToken`, `makeMember` test helpers (reused by later stages) |
| `apps/api/test/auth/password.test.ts` | create | scrypt hash/verify tests |
| `apps/api/test/auth/tokens.test.ts` | create | token + link tests |
| `apps/api/test/auth/roles.test.ts` | create | role ordering and `requireRole` tests |
| `apps/api/test/auth/session.test.ts` | create | authenticator tests (tv revocation, cache, links, service) |
| `apps/api/test/auth/jwt.test.ts` | modify | user-claims round trip |
| `apps/api/test/db/accounts.test.ts` | create | db layer tests incl. last-Owner invariant under concurrency |
| `apps/api/test/accounts/role-matrix.test.ts` | create | every role × every mutating meeting/document route, cross-team isolation, links gate |
| `apps/api/test/accounts/auth-endpoints.test.ts` | create | login, rate limit, me, profile, password change |
| `apps/api/test/accounts/team-endpoints.test.ts` | create | invites (expiry/revocation/reuse), members, last Owner, reset links, rename, removal |
| `apps/api/test/accounts/create-owner.test.ts` | create | `createOwner` tests |
| `apps/api/test/socket/accounts-socket.test.ts` | create | socket handshake, cross-team, Viewer setState, removal disconnect |
| `apps/api/test/auth.test.ts`, `brief-endpoint.test.ts`, `platforms-endpoint.test.ts`, `tickets-endpoint.test.ts` | modify | pass `allowLinks: true` where they use legacy viewer tokens |
| `apps/web/src/auth.ts` | modify | `setToken`, `tokenKind` |
| `apps/web/src/accountsApi.ts` | create | typed fetch functions for every account endpoint |
| `apps/web/src/session.ts` | create | Zustand session store, `initSession`, `applySignIn`, `signOut`, `useCan`, members + aliases |
| `apps/web/src/nav.ts` | modify | routes `signin`, `invite`, `setPassword`, `team`, `profile` |
| `apps/web/src/views/AuthCard.tsx` | create | centred card shell for the signed-out pages |
| `apps/web/src/views/SignIn.tsx` | create | sign-in page |
| `apps/web/src/views/AcceptInvite.tsx` | create | accept-invite and set-password page (one component, two modes) |
| `apps/web/src/views/TeamView.tsx` | create | Team page (members, roles, aliases, invites, reset links, rename) |
| `apps/web/src/views/ProfileView.tsx` | create | My profile page (name, aliases, password, sign out) |
| `apps/web/src/components/SpeakerAlias.tsx` | create | "Who is this?" → "This is <member>" for unmatched transcript speakers |
| `apps/web/src/App.tsx` | modify | gate on session status; Team/Profile views; `UNAUTHORISED` signs out |
| `apps/web/src/main.tsx` | modify | call `initSession` before rendering |
| `apps/web/src/socket/client.ts` | modify | handshake refusal and server disconnect announce sign-out |
| `apps/web/src/shell/Sidebar.tsx` | modify | name + role footer, Team link for Owner/Admin |
| `apps/web/src/panels/TranscriptPanel.tsx` | modify | render `SpeakerAlias` beside each speaker |
| `apps/web/src/components/JoinCall.tsx`, `DocumentsPanel.tsx`, `MeetingHeader.tsx`, `StateStepper.tsx`, `panels/NotesPanel.tsx`, `panels/OpenItems.tsx`, `panels/AgendaPanel.tsx` | modify | disable/hide controls the role cannot use, with a tooltip |
| `apps/web/test/stubApi.ts` | create | fetch stub keyed by `METHOD /path` for page tests |
| `apps/web/test/session.test.ts`, `SignIn.test.tsx`, `AcceptInvite.test.tsx`, `role-controls.test.tsx`, `TeamView.test.tsx`, `ProfileView.test.tsx`, `Sidebar.test.tsx`, `SpeakerAlias.test.tsx` | create | web tests per task |
| `apps/web/test/nav.test.ts`, `App.test.tsx` | modify | new routes; refused token now shows sign-in |
| `apps/ingest-worker/src/bot/handler.ts` | modify | `signInLink` dep: dashboard command links to sign-in |
| `apps/ingest-worker/src/index.ts` | modify | pass `signInLink` when the worker has an `API_TOKEN` |
| `apps/ingest-worker/test/bot-dashboard.test.ts` | create | dashboard reply links to sign-in |
| `e2e/accounts.spec.ts` | create | owner sets password → signs in → invites → teammate accepts → sees team |

---

## Task 1: Auth primitives (password hashing, one-time tokens, roles)

**Files:**
- Create: `apps/api/src/auth/password.ts`, `apps/api/src/auth/tokens.ts`, `apps/api/src/auth/roles.ts`
- Test: `apps/api/test/auth/password.test.ts`, `apps/api/test/auth/tokens.test.ts`, `apps/api/test/auth/roles.test.ts`

**Interfaces:**
- Consumes: `node:crypto` (`scrypt`, `randomBytes`, `timingSafeEqual`, `createHash`), `express` types.
- Produces:
  - `hashPassword(password: string): Promise<string>` → `scrypt$16384$8$1$<salt b64url>$<hash b64url>`
  - `verifyPassword(password: string, stored: string): Promise<boolean>`
  - `passwordProblem(password: string): string | null`, `MIN_PASSWORD_LENGTH = 10`
  - `createOneTimeToken(): OneTimeToken` (`{ token: string; tokenHash: string }`), `hashToken(token: string): string`, `accountLink(baseUrl: string, kind: 'invite' | 'reset', token: string): string`, `INVITE_TTL_MS`, `PASSWORD_LINK_TTL_MS`
  - `ROLES`, `INVITABLE_ROLES`, `type Role`, `type InvitableRole`, `interface Principal`, `type AuthedRequest`, `isRole(v: unknown): v is Role`, `roleAtLeast(role: Role | 'service', min: Role): boolean`, `roleLabel(role: Role): string`, `principalOf(req: Request): Principal | null`, `checkRole(req: Request, res: Response, min: Role): boolean`, `requireRole(min: Role): RequestHandler`

- [ ] **Step 1: Write the failing tests**

`apps/api/test/auth/password.test.ts`:

```ts
import { describe, it, expect } from 'vitest';
import { hashPassword, verifyPassword, passwordProblem, MIN_PASSWORD_LENGTH } from '../../src/auth/password.js';

describe('hashPassword', () => {
  it('stores the scrypt parameters with the hash', async () => {
    const stored = await hashPassword('correct-horse-battery');
    expect(stored).toMatch(/^scrypt\$16384\$8\$1\$[A-Za-z0-9_-]+\$[A-Za-z0-9_-]+$/);
  });

  it('salts every hash, so equal passwords do not look equal', async () => {
    expect(await hashPassword('correct-horse-battery')).not.toBe(await hashPassword('correct-horse-battery'));
  });
});

describe('verifyPassword', () => {
  it('accepts the right password and refuses a wrong one', async () => {
    const stored = await hashPassword('correct-horse-battery');
    expect(await verifyPassword('correct-horse-battery', stored)).toBe(true);
    expect(await verifyPassword('correct-horse-batterz', stored)).toBe(false);
  });

  it('refuses a malformed stored hash instead of throwing', async () => {
    expect(await verifyPassword('anything-at-all', 'plaintext')).toBe(false);
    expect(await verifyPassword('anything-at-all', 'scrypt$3$8$1$abc$def')).toBe(false);
  });
});

describe('passwordProblem', () => {
  it('asks for at least ten characters', () => {
    expect(MIN_PASSWORD_LENGTH).toBe(10);
    expect(passwordProblem('123456789')).toBe('Use at least 10 characters.');
    expect(passwordProblem('1234567890')).toBeNull();
  });
});
```

`apps/api/test/auth/tokens.test.ts`:

```ts
import { describe, it, expect } from 'vitest';
import { createHash } from 'node:crypto';
import { accountLink, createOneTimeToken, hashToken, INVITE_TTL_MS, PASSWORD_LINK_TTL_MS } from '../../src/auth/tokens.js';

describe('createOneTimeToken', () => {
  it('is 32 random bytes, kept only as its sha-256', () => {
    const { token, tokenHash } = createOneTimeToken();
    expect(Buffer.from(token, 'base64url')).toHaveLength(32);
    expect(tokenHash).toBe(createHash('sha256').update(token).digest('hex'));
    expect(hashToken(token)).toBe(tokenHash);
  });

  it('never repeats', () => {
    expect(createOneTimeToken().token).not.toBe(createOneTimeToken().token);
  });
});

describe('lifetimes', () => {
  it('gives invites 7 days and password links 24 hours', () => {
    expect(INVITE_TTL_MS).toBe(7 * 86_400_000);
    expect(PASSWORD_LINK_TTL_MS).toBe(86_400_000);
  });
});

describe('accountLink', () => {
  it('puts the token in the fragment, so no server logs it', () => {
    expect(accountLink('https://ct.example/', 'invite', 'abc')).toBe('https://ct.example/#invite=abc');
    expect(accountLink('http://localhost:5173', 'reset', 'xyz')).toBe('http://localhost:5173/#reset=xyz');
  });
});
```

`apps/api/test/auth/roles.test.ts`:

```ts
import { describe, it, expect, vi } from 'vitest';
import type { Request, Response } from 'express';
import { checkRole, isRole, requireRole, roleAtLeast, roleLabel, type Principal } from '../../src/auth/roles.js';

const ORG = '3f8a1c2e-0000-4000-8000-000000000010';
const reqWith = (principal?: Principal): Request => ({ principal }) as unknown as Request;
const res = () => {
  const r = { statusCode: 0, body: undefined as unknown, status: vi.fn(), json: vi.fn() };
  r.status.mockImplementation((code: number) => {
    r.statusCode = code;
    return r;
  });
  r.json.mockImplementation((body: unknown) => {
    r.body = body;
    return r;
  });
  return r;
};

describe('roleAtLeast', () => {
  it('orders viewer < member < admin < owner, and service outranks all', () => {
    expect(roleAtLeast('viewer', 'member')).toBe(false);
    expect(roleAtLeast('member', 'member')).toBe(true);
    expect(roleAtLeast('admin', 'owner')).toBe(false);
    expect(roleAtLeast('owner', 'admin')).toBe(true);
    expect(roleAtLeast('service', 'owner')).toBe(true);
  });

  it('knows its roles and their labels', () => {
    expect(isRole('admin')).toBe(true);
    expect(isRole('service')).toBe(false);
    expect(roleLabel('viewer')).toBe('Viewer');
  });
});

describe('checkRole / requireRole', () => {
  it('lets development (no principal) through', () => {
    const r = res();
    expect(checkRole(reqWith(), r as unknown as Response, 'owner')).toBe(true);
  });

  it('refuses a low role with a 403 and a reason the UI can show', () => {
    const r = res();
    const viewer: Principal = { kind: 'user', orgId: ORG, role: 'viewer', userId: 'u1' };
    expect(checkRole(reqWith(viewer), r as unknown as Response, 'member')).toBe(false);
    expect(r.statusCode).toBe(403);
    expect(r.body).toEqual({ error: 'forbidden', reason: 'This needs the Member role or higher.' });
  });

  it('calls next for an allowed role', () => {
    const next = vi.fn();
    const admin: Principal = { kind: 'user', orgId: ORG, role: 'admin', userId: 'u1' };
    requireRole('admin')(reqWith(admin), res() as unknown as Response, next);
    expect(next).toHaveBeenCalledOnce();
  });
});
```

- [ ] **Step 2: Run them to see them fail**

Run: `pnpm vitest run apps/api/test/auth/password.test.ts apps/api/test/auth/tokens.test.ts apps/api/test/auth/roles.test.ts`
Expected: FAIL — `Failed to load url ../../src/auth/password.js` (and the same for `tokens.js`, `roles.js`).

- [ ] **Step 3: Implement**

`apps/api/src/auth/password.ts`:

```ts
import { randomBytes, scrypt as scryptCallback, timingSafeEqual, type ScryptOptions } from 'node:crypto';

/** 16 MiB of memory per hash: slow for a guesser, quick enough for a login. */
const N = 16384;
const R = 8;
const P = 1;
const KEY_LENGTH = 64;
const SALT_BYTES = 16;

export const MIN_PASSWORD_LENGTH = 10;

function scrypt(password: string, salt: Buffer, keyLength: number, options: ScryptOptions): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scryptCallback(password, salt, keyLength, options, (err, key) => (err ? reject(err) : resolve(key)));
  });
}

/**
 * `scrypt$N$r$p$salt$hash`. The parameters travel with the hash, so they can be raised
 * later without invalidating the hashes already stored.
 */
export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(SALT_BYTES);
  const key = await scrypt(password, salt, KEY_LENGTH, { N, r: R, p: P });
  return ['scrypt', N, R, P, salt.toString('base64url'), key.toString('base64url')].join('$');
}

/** Constant-time on the derived key; a malformed stored hash is a refusal, never a throw. */
export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const parts = stored.split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
  const [, n, r, p, salt, hash] = parts as [string, string, string, string, string, string];
  const expected = Buffer.from(hash, 'base64url');
  if (expected.length === 0) return false;
  try {
    const actual = await scrypt(password, Buffer.from(salt, 'base64url'), expected.length, {
      N: Number(n),
      r: Number(r),
      p: Number(p),
    });
    return actual.length === expected.length && timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}

export function passwordProblem(password: string): string | null {
  return password.length >= MIN_PASSWORD_LENGTH ? null : `Use at least ${MIN_PASSWORD_LENGTH} characters.`;
}
```

`apps/api/src/auth/tokens.ts`:

```ts
import { createHash, randomBytes } from 'node:crypto';

export const INVITE_TTL_MS = 7 * 86_400_000;
export const PASSWORD_LINK_TTL_MS = 86_400_000;

export interface OneTimeToken {
  /** Shown once, in the link. Never stored, never logged. */
  token: string;
  /** What the database keeps: a leaked table cannot be replayed as links. */
  tokenHash: string;
}

export function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

export function createOneTimeToken(): OneTimeToken {
  const token = randomBytes(32).toString('base64url');
  return { token, tokenHash: hashToken(token) };
}

/** In the fragment, like the old dashboard links: no proxy or api log ever sees it. */
export function accountLink(baseUrl: string, kind: 'invite' | 'reset', token: string): string {
  return `${baseUrl.replace(/\/+$/, '')}/#${kind}=${token}`;
}
```

`apps/api/src/auth/roles.ts`:

```ts
import type { NextFunction, Request, RequestHandler, Response } from 'express';

export const ROLES = ['viewer', 'member', 'admin', 'owner'] as const;
export type Role = (typeof ROLES)[number];
/** An invite never makes an Owner: Owners are made by an Owner, on the Team page. */
export const INVITABLE_ROLES = ['admin', 'member', 'viewer'] as const;
export type InvitableRole = (typeof INVITABLE_ROLES)[number];

/** Who is calling, once the token has been checked. Later stages read this too. */
export interface Principal {
  kind: 'service' | 'link' | 'user';
  orgId: string;
  /** 'service' outranks every role: the bot does what it is wired to do. */
  role: Role | 'service';
  /** Set for `kind: 'user'` only. */
  userId: string | null;
}

export type AuthedRequest = Request & { principal?: Principal; orgId?: string; role?: string };

const RANK: Record<Role, number> = { viewer: 0, member: 1, admin: 2, owner: 3 };
const LABEL: Record<Role, string> = { viewer: 'Viewer', member: 'Member', admin: 'Admin', owner: 'Owner' };

export function isRole(value: unknown): value is Role {
  return typeof value === 'string' && (ROLES as readonly string[]).includes(value);
}

export function roleAtLeast(role: Role | 'service', min: Role): boolean {
  return role === 'service' || RANK[role] >= RANK[min];
}

export function roleLabel(role: Role): string {
  return LABEL[role];
}

/** Null in development, where no token is asked for and nothing is checked. */
export function principalOf(req: Request): Principal | null {
  return (req as AuthedRequest).principal ?? null;
}

/** Inline form, for a route whose minimum depends on its body. */
export function checkRole(req: Request, res: Response, min: Role): boolean {
  const principal = principalOf(req);
  if (principal === null || roleAtLeast(principal.role, min)) return true;
  res.status(403).json({ error: 'forbidden', reason: `This needs the ${LABEL[min]} role or higher.` });
  return false;
}

/** The one guard every mutating route uses (spec §1 Enforcement). */
export function requireRole(min: Role): RequestHandler {
  return (req: Request, res: Response, next: NextFunction) => {
    if (checkRole(req, res, min)) next();
  };
}
```

- [ ] **Step 4: Run the tests to see them pass**

Run: `pnpm vitest run apps/api/test/auth/password.test.ts apps/api/test/auth/tokens.test.ts apps/api/test/auth/roles.test.ts`
Expected: PASS — 14 tests.

- [ ] **Step 5: Commit**

```bash
git add apps/api/src/auth/password.ts apps/api/src/auth/tokens.ts apps/api/src/auth/roles.ts apps/api/test/auth/password.test.ts apps/api/test/auth/tokens.test.ts apps/api/test/auth/roles.test.ts
git commit -m "feat(api): scrypt passwords, one-time tokens and the role helper for accounts" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

## Task 2: Accounts migration and data layer

**Files:**
- Create: `db/migrations/018_accounts.sql`, `apps/api/src/db/accounts.ts`
- Test: `apps/api/test/db/accounts.test.ts`

**Interfaces:**
- Consumes: `Role`, `InvitableRole` (Task 1 `auth/roles.ts`); `createOneTimeToken`, `hashToken`, `INVITE_TTL_MS`, `PASSWORD_LINK_TTL_MS` (Task 1 `auth/tokens.ts`); `createOrg` from `db/meetings.ts`.
- Produces (all in `apps/api/src/db/accounts.ts`; `Db = Pool | PoolClient`):
  - Types: `UserRow { id; email; name; passwordHash: string | null; tokenVersion: number; disabledAt: string | null; createdAt: string }`, `MemberRow { userId; orgId; email; name; role: Role; aliases: string[]; joinedAt: string }`, `MembershipAuth { tokenVersion: number; disabledAt: string | null; role: Role; aliases: string[] }`, `PendingInvite { id; email; role: InvitableRole; invitedBy: string | null; createdAt; expiresAt }`, `InviteInfo { id; orgId; teamName; email; role: InvitableRole; expiresAt }`, `PasswordLinkInfo { id; userId; orgId; teamName; email; name; expiresAt }`, `MemberChange = 'ok' | 'not_found' | 'last_owner'`
  - `normaliseAliases(aliases: string[]): string[]`
  - `createUser(db, { email, name, passwordHash: string | null }): Promise<UserRow>`
  - `findUserByEmail(db, email): Promise<UserRow | null>`, `getUser(db, id): Promise<UserRow | null>`
  - `setPassword(db, userId, passwordHash): Promise<number>` (bumps and returns token_version), `setUserName(db, userId, name): Promise<void>`
  - `addMembership(db, { userId, orgId, role }): Promise<boolean>`, `makeOwner(db, userId, orgId): Promise<void>`
  - `getMembershipAuth(db, userId, orgId): Promise<MembershipAuth | null>`, `firstMembership(db, userId): Promise<{ orgId: string; role: Role } | null>`
  - `listMembers(db, orgId): Promise<MemberRow[]>`, `getMember(db, orgId, userId): Promise<MemberRow | null>`, `setMemberAliases(db, orgId, userId, aliases): Promise<MemberRow | null>`
  - `changeMemberRole(pool, orgId, userId, role): Promise<MemberChange>`, `removeMember(pool, orgId, userId): Promise<MemberChange>`
  - `getOrgName(db, orgId): Promise<string | null>`, `renameOrg(db, orgId, name): Promise<boolean>`
  - `createInvite(db, { orgId, email, role, invitedBy }, now?): Promise<{ id; token; expiresAt }>`, `listPendingInvites(db, orgId): Promise<PendingInvite[]>`, `revokeInvite(db, orgId, id): Promise<boolean>`, `findInvite(db, token): Promise<InviteInfo | null>`, `claimInvite(pool, inviteId, who: { userId: string } | { name: string; passwordHash: string }): Promise<{ userId; orgId } | null>`
  - `createPasswordLink(db, { userId, orgId, createdBy }, now?): Promise<{ token; expiresAt }>`, `findPasswordLink(db, token): Promise<PasswordLinkInfo | null>`, `consumePasswordLink(pool, token, { passwordHash, name? }): Promise<{ userId; orgId } | null>`

- [ ] **Step 1: Write the failing test**

`apps/api/test/db/accounts.test.ts`:

```ts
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
    expect(await changeMemberRole(pool, org, owner.id, 'admin')).toBe('last_owner');
    expect(await removeMember(pool, org, owner.id)).toBe('last_owner');
    expect((await getMember(pool, org, owner.id))?.role).toBe('owner');
  });

  it('allows it once there is a second Owner, and says not_found for a stranger', async () => {
    const org = await createOrg(pool, 'acc-two-owners');
    const a = await newUser('A');
    const b = await newUser('B');
    await makeOwner(pool, a.id, org);
    await addMembership(pool, { userId: b.id, orgId: org, role: 'member' });
    expect(await changeMemberRole(pool, org, b.id, 'owner')).toBe('ok');
    expect(await changeMemberRole(pool, org, a.id, 'viewer')).toBe('ok');
    expect(await removeMember(pool, org, randomUUID())).toBe('not_found');
  });

  it('holds when two Owners demote each other at the same moment', async () => {
    const org = await createOrg(pool, 'acc-race');
    const a = await newUser('A');
    const b = await newUser('B');
    await makeOwner(pool, a.id, org);
    await makeOwner(pool, b.id, org);
    const outcomes = await Promise.all([
      changeMemberRole(pool, org, a.id, 'member'),
      changeMemberRole(pool, org, b.id, 'member'),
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
```

- [ ] **Step 2: Run it to see it fail**

Run: `docker compose up -d; pnpm vitest run apps/api/test/db/accounts.test.ts`
Expected: FAIL — `Failed to load url ../../src/db/accounts.js`.

- [ ] **Step 3: Implement the migration**

`db/migrations/018_accounts.sql`:

```sql
-- Accounts (spec 2026-12-02 §1). Additive: no existing table changes.
create extension if not exists citext;

do $$ begin
  create type member_role as enum ('owner', 'admin', 'member', 'viewer');
exception when duplicate_object then null; end $$;

create table if not exists users (
  id             uuid primary key default gen_random_uuid(),
  email          citext not null unique,
  name           text not null default '',
  -- scrypt$N$r$p$salt$hash; null until the person sets a password from a link.
  password_hash  text,
  -- Bumped on every password change: tokens carrying an older value stop working.
  token_version  int not null default 0,
  disabled_at    timestamptz,
  created_at     timestamptz not null default now()
);

create table if not exists memberships (
  user_id    uuid not null references users(id) on delete cascade,
  org_id     uuid not null references orgs(id) on delete cascade,
  role       member_role not null,
  -- Other names the transcript uses for this person ("Speaker 2", a Discord nick).
  aliases    text[] not null default '{}',
  joined_at  timestamptz not null default now(),
  primary key (user_id, org_id)
);
create index if not exists memberships_org_idx on memberships (org_id);

create table if not exists invites (
  id           uuid primary key default gen_random_uuid(),
  org_id       uuid not null references orgs(id) on delete cascade,
  email        citext not null,
  role         member_role not null check (role <> 'owner'),
  -- sha-256 of a random 32-byte token; the token itself is shown once and never stored.
  token_hash   text not null unique,
  invited_by   uuid references users(id) on delete set null,
  created_at   timestamptz not null default now(),
  expires_at   timestamptz not null,
  accepted_at  timestamptz,
  revoked_at   timestamptz
);
create index if not exists invites_pending_idx on invites (org_id)
  where accepted_at is null and revoked_at is null;

-- One-time set-password links: the root Owner's first password and admin reset links.
create table if not exists password_links (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null references users(id) on delete cascade,
  org_id      uuid not null references orgs(id) on delete cascade,
  token_hash  text not null unique,
  created_by  uuid references users(id) on delete set null,
  created_at  timestamptz not null default now(),
  expires_at  timestamptz not null,
  used_at     timestamptz
);
```

- [ ] **Step 4: Implement the data layer**

`apps/api/src/db/accounts.ts`:

```ts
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

export type MemberChange = 'ok' | 'not_found' | 'last_owner';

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

export async function changeMemberRole(pool: Pool, orgId: string, userId: string, role: Role): Promise<MemberChange> {
  return inTransaction(pool, async (client) => {
    const owners = await lockOwners(client, orgId);
    const current = await lockedRole(client, orgId, userId);
    if (current === null) return 'not_found';
    if (current === 'owner' && role !== 'owner' && owners.length <= 1) return 'last_owner';
    await client.query('update memberships set role = $3 where org_id = $1 and user_id = $2', [orgId, userId, role]);
    return 'ok';
  });
}

export async function removeMember(pool: Pool, orgId: string, userId: string): Promise<MemberChange> {
  return inTransaction(pool, async (client) => {
    const owners = await lockOwners(client, orgId);
    const current = await lockedRole(client, orgId, userId);
    if (current === null) return 'not_found';
    if (current === 'owner' && owners.length <= 1) return 'last_owner';
    await client.query('delete from memberships where org_id = $1 and user_id = $2', [orgId, userId]);
    return 'ok';
  });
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
  db: Db,
  input: { orgId: string; email: string; role: InvitableRole; invitedBy: string | null },
  now: number = Date.now(),
): Promise<{ id: string; token: string; expiresAt: string }> {
  const email = input.email.trim();
  await db.query(
    `update invites set revoked_at = now()
      where org_id = $1 and email = $2 and accepted_at is null and revoked_at is null`,
    [input.orgId, email],
  );
  const { token, tokenHash } = createOneTimeToken();
  const expiresAt = new Date(now + INVITE_TTL_MS);
  const { rows } = await db.query<{ id: string }>(
    `insert into invites (org_id, email, role, token_hash, invited_by, expires_at)
     values ($1, $2, $3, $4, $5, $6) returning id`,
    [input.orgId, email, input.role, tokenHash, input.invitedBy, expiresAt],
  );
  return { id: rows[0]!.id, token, expiresAt: expiresAt.toISOString() };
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
    await client.query('update invites set accepted_at = now() where id = $1', [inviteId]);
    return { userId, orgId: invite.org_id };
  });
}

/** A newer link for the same person kills the older ones. */
export async function createPasswordLink(
  db: Db,
  input: { userId: string; orgId: string; createdBy: string | null },
  now: number = Date.now(),
): Promise<{ token: string; expiresAt: string }> {
  await db.query('update password_links set used_at = now() where user_id = $1 and used_at is null', [input.userId]);
  const { token, tokenHash } = createOneTimeToken();
  const expiresAt = new Date(now + PASSWORD_LINK_TTL_MS);
  await db.query(
    'insert into password_links (user_id, org_id, token_hash, created_by, expires_at) values ($1, $2, $3, $4, $5)',
    [input.userId, input.orgId, tokenHash, input.createdBy, expiresAt],
  );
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
```

- [ ] **Step 5: Run the test to see it pass**

Run: `pnpm vitest run apps/api/test/db/accounts.test.ts apps/api/test/db/migrate.test.ts`
Expected: PASS — 13 tests in `accounts.test.ts`, existing `migrate.test.ts` still green.

- [ ] **Step 6: Commit**

```bash
git add db/migrations/018_accounts.sql apps/api/src/db/accounts.ts apps/api/test/db/accounts.test.ts
git commit -m "feat(api): users, memberships, invites and password links, with the last-Owner invariant in a transaction" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

## Task 3: User JWT claims and the Authenticator (membership, tv, disabled, ≤ 30 s cache)

**Files:**
- Modify: `apps/api/src/auth/jwt.ts:3-14` (the `Claims` interface)
- Create: `apps/api/src/auth/session.ts`, `apps/api/test/helpers/accounts.ts`
- Test: `apps/api/test/auth/session.test.ts`; modify `apps/api/test/auth/jwt.test.ts` (append one test inside `describe('signJwt')`)

**Interfaces:**
- Consumes: `verifyJwt`, `signJwt` (`auth/jwt.ts`); `getMembershipAuth`, `MembershipAuth`, `createUser`, `addMembership` (Task 2); `Principal`, `Role`, `hashPassword` (Task 1).
- Produces:
  - `Claims.role?: 'service' | 'viewer' | 'owner' | 'admin' | 'member'`, `Claims.tv?: number`, `Claims.kind?: 'user'`
  - `MEMBERSHIP_CACHE_MS = 30_000`
  - `type AuthResult = { ok: true; principal: Principal } | { ok: false; reason: string }`
  - `interface Authenticator { authenticate(token: string): Promise<AuthResult>; invalidateUser(userId: string): void }`
  - `createAuthenticator(opts: { secret: string; pool?: Pool; allowLinks: boolean; cacheMs?: number; now?: () => number }): Authenticator`
  - Test helpers (`apps/api/test/helpers/accounts.ts`): `TEST_SECRET`, `TEST_PASSWORD`, `userToken(orgId: string, userId: string, role: Role, tv?: number, secret?: string): string`, `makeMember(pool: Pool, orgId: string, role: Role, opts?: { email?: string; name?: string; password?: string }): Promise<TestMember>` with `TestMember = { userId: string; email: string; password: string; token: string }`

- [ ] **Step 1: Write the failing tests**

Append inside `describe('signJwt', …)` in `apps/api/test/auth/jwt.test.ts`:

```ts
  it('carries an account’s claims: user id, role, token version and kind', () => {
    const sub = '3f8a1c2e-0000-4000-8000-0000000000aa';
    const token = signJwt({ org: ORG, sub, role: 'admin', tv: 3, kind: 'user' }, SECRET, 7 * 86_400);
    const result = verifyJwt(token, SECRET);
    expect(result.ok && result.claims).toMatchObject({ org: ORG, sub, role: 'admin', tv: 3, kind: 'user' });
  });
```

`apps/api/test/helpers/accounts.ts`:

```ts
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
```

`apps/api/test/auth/session.test.ts`:

```ts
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
```

- [ ] **Step 2: Run them to see them fail**

Run: `pnpm vitest run apps/api/test/auth/session.test.ts; pnpm --filter @clausetrace/api typecheck`
Expected: FAIL — `Failed to load url ../../src/auth/session.js`; typecheck reports `Type '"admin"' is not assignable to type '"service" | "viewer" | undefined'` in `jwt.test.ts`.

- [ ] **Step 3: Implement**

Replace the `Claims` interface in `apps/api/src/auth/jwt.ts` (lines 3-14) with:

```ts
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
```

`apps/api/src/auth/session.ts`:

```ts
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
```

- [ ] **Step 4: Run the tests to see them pass**

Run: `pnpm vitest run apps/api/test/auth/jwt.test.ts apps/api/test/auth/session.test.ts; pnpm --filter @clausetrace/api typecheck`
Expected: PASS — `session.test.ts` 11 tests, `jwt.test.ts` all green including the new test; typecheck exits 0.

- [ ] **Step 5: Commit**

```bash
git add apps/api/src/auth/jwt.ts apps/api/src/auth/session.ts apps/api/test/helpers/accounts.ts apps/api/test/auth/session.test.ts apps/api/test/auth/jwt.test.ts
git commit -m "feat(api): an authenticator that checks membership, token version and disabled users behind a 30 s cache" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

## Task 4: Enforcement on every HTTP route (requireRole, AUTH_ALLOW_LINKS, cross-team isolation)

**Files:**
- Modify: `apps/api/src/server.ts` — imports (lines 1-37), `ServerDeps` (lines 103-145), auth middleware (lines 316-339), `/api/links` (lines 367-383), and the route lines listed in Step 3
- Modify: `apps/api/src/routes/documents.ts:1, 8-11, 32, 72`
- Modify (add `allowLinks: true`): `apps/api/test/auth.test.ts`, `apps/api/test/brief-endpoint.test.ts`, `apps/api/test/platforms-endpoint.test.ts`, `apps/api/test/tickets-endpoint.test.ts`
- Test: `apps/api/test/accounts/role-matrix.test.ts`

**Interfaces:**
- Consumes: `createAuthenticator`, `Authenticator` (Task 3); `requireRole`, `checkRole`, `AuthedRequest`, `Role`, `roleAtLeast` (Task 1); `makeMember`, `userToken`, `TEST_SECRET` (Task 3 helper).
- Produces:
  - `ServerDeps.allowLinks?: boolean` (default `process.env.AUTH_ALLOW_LINKS === 'on'`), `ServerDeps.authenticator?: Authenticator`
  - Inside `createServer`: `secret: string`, `authOn: boolean`, `allowLinks: boolean`, `authenticator: Authenticator | null` (Task 5 mounts account routes with them)
  - Every authenticated request carries `req.principal: Principal` (read with `principalOf`)
  - `POST /api/links` → `403 { error: 'links_disabled' }` while links are off
  - Role enforcement (403 `{ error: 'forbidden', reason: 'This needs the <Role> role or higher.' }`):

| Route | Minimum |
|---|---|
| `POST /api/search`, `POST /api/brief`, `POST /api/ask`, `POST /api/study/sessions`, `POST /api/study/sessions/:id/events`, `POST /api/study/sessions/:id/finish` | viewer (reads that use POST) |
| `POST /api/meetings` with `meetingUrl` (add bot to a call) | member |
| `POST /api/meetings` without `meetingUrl` | service only (unchanged) |
| `POST /api/meetings/:id/tickets`, `POST /api/meetings/:id/tickets/all` (create GitHub issue) | member |
| `PUT /api/meetings/:id/agenda`, `PATCH /api/meetings/:id/type`, `PATCH /api/action-items/:id` (edit notes) | member |
| `POST /api/meetings/:id/consent`, `POST /api/meetings/:id/consume` | member (the worker's service token passes) |
| `POST /api/meetings/:id/close` (end meeting) | member |
| `POST /api/documents`, `DELETE /api/documents/:id` | member |
| `POST /api/links` | service only, and only while `AUTH_ALLOW_LINKS=on` |
| every `GET` | any signed-in role (unchanged) |

- [ ] **Step 1: Write the failing test**

`apps/api/test/accounts/role-matrix.test.ts`:

```ts
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import type { Express } from 'express';
import type { Pool } from 'pg';
import { createPool } from '../../src/db/pool.js';
import { runMigrations } from '../../src/db/migrate.js';
import { createOrg, createMeeting } from '../../src/db/meetings.js';
import { signJwt } from '../../src/auth/jwt.js';
import { roleAtLeast, type Role } from '../../src/auth/roles.js';
import { createServer } from '../../src/server.js';
import { makeMember, userToken, TEST_SECRET } from '../helpers/accounts.js';

const ROLES: Role[] = ['viewer', 'member', 'admin', 'owner'];
const tokens = {} as Record<Role, string>;
let pool: Pool;
let orgA: string;
let orgB: string;
let meeting: string;
let app: Express;

beforeAll(async () => {
  pool = createPool();
  await runMigrations(pool);
  orgA = await createOrg(pool, 'matrix-a');
  orgB = await createOrg(pool, 'matrix-b');
  meeting = await createMeeting(pool, { orgId: orgA, title: 'Matrix', severity: 'SEV-3' });
  for (const role of ROLES) tokens[role] = (await makeMember(pool, orgA, role)).token;
  app = createServer({
    pool,
    authSecret: TEST_SECRET,
    allowLinks: false,
    onConsume: () => undefined,
    closer: async () => null,
    ask: async () => ({ answer: 'a', citations: [], answeredBy: 'retrieval' }),
    brief: async () => ({ topic: 't' }) as never,
    search: async () => [],
  });
});
afterAll(async () => {
  await pool.end();
});

interface Row {
  action: string;
  min: Role;
  call: () => request.Test;
}

const rows: Row[] = [
  { action: 'read a meeting', min: 'viewer', call: () => request(app).get(`/api/meetings/${meeting}`) },
  { action: 'ask memory', min: 'viewer', call: () => request(app).post('/api/ask').send({ orgId: orgA, question: 'why?' }) },
  { action: 'brief', min: 'viewer', call: () => request(app).post('/api/brief').send({ topic: 'auth' }) },
  { action: 'search', min: 'viewer', call: () => request(app).post('/api/search').send({ situationText: 'redis' }) },
  {
    action: 'add the bot to a call',
    min: 'member',
    call: () => request(app).post('/api/meetings').send({ orgId: orgA, title: 'Call', meetingUrl: 'https://meet.google.com/abc-defg-hij' }),
  },
  { action: 'end a meeting', min: 'member', call: () => request(app).post(`/api/meetings/${meeting}/close`) },
  { action: 'edit the agenda', min: 'member', call: () => request(app).put(`/api/meetings/${meeting}/agenda`).send({ items: ['Auth'] }) },
  { action: 'set the meeting type', min: 'member', call: () => request(app).patch(`/api/meetings/${meeting}/type`).send({ type: 'planning' }) },
  {
    action: 'mark an action item done',
    min: 'member',
    call: () => request(app).patch('/api/action-items/3f8a1c2e-0000-4000-8000-0000000000cc').send({ status: 'done' }),
  },
  { action: 'create a GitHub issue', min: 'member', call: () => request(app).post(`/api/meetings/${meeting}/tickets`).send({ text: 'Ship it' }) },
  { action: 'file every action item', min: 'member', call: () => request(app).post(`/api/meetings/${meeting}/tickets/all`) },
  { action: 'record consent', min: 'member', call: () => request(app).post(`/api/meetings/${meeting}/consent`).send({ messageId: 'm1' }) },
  { action: 'start the consumer', min: 'member', call: () => request(app).post(`/api/meetings/${meeting}/consume`) },
  {
    action: 'upload a document',
    min: 'member',
    call: () => request(app).post('/api/documents?name=a.txt').set('content-type', 'application/octet-stream').send(Buffer.from('hello')),
  },
  { action: 'delete a document', min: 'member', call: () => request(app).delete('/api/documents/3f8a1c2e-0000-4000-8000-0000000000dd') },
];

describe('the role matrix (meetings, notes, documents)', () => {
  for (const row of rows) {
    for (const role of ROLES) {
      const allowed = roleAtLeast(role, row.min);
      it(`${row.action}: ${role} is ${allowed ? 'allowed' : 'refused'}`, async () => {
        const res = await row.call().set('authorization', `Bearer ${tokens[role]}`);
        if (allowed) {
          expect(res.status).not.toBe(403);
          expect(res.status).not.toBe(401);
        } else {
          expect(res.status).toBe(403);
          expect(res.body).toEqual({ error: 'forbidden', reason: 'This needs the Member role or higher.' });
        }
      });
    }
  }

  it('keeps opening a meeting with no call to join the bot’s alone', async () => {
    const res = await request(app).post('/api/meetings').set('authorization', `Bearer ${tokens.owner}`).send({ orgId: orgA, title: 'Bare' });
    expect(res.status).toBe(403);
  });
});

describe('cross-team isolation over HTTP', () => {
  it('hides team A’s meeting from team B’s Owner behind a 404', async () => {
    const outsider = await makeMember(pool, orgB, 'owner');
    await request(app).get(`/api/meetings/${meeting}`).set('authorization', `Bearer ${outsider.token}`).expect(404);
    await request(app).put(`/api/meetings/${meeting}/agenda`).set('authorization', `Bearer ${outsider.token}`).send({ items: ['x'] }).expect(404);
  });

  it('refuses an account token for a team the person is not in', async () => {
    const m = await makeMember(pool, orgB, 'member');
    await request(app).get(`/api/meetings/${meeting}`).set('authorization', `Bearer ${userToken(orgA, m.userId, 'member')}`).expect(401);
  });
});

describe('legacy links and service tokens', () => {
  const link = () => signJwt({ org: orgA, sub: 'link', role: 'viewer' }, TEST_SECRET, 3600);
  const service = () => signJwt({ org: orgA, sub: 'ingest-worker', role: 'service' }, TEST_SECRET, 3600);

  it('refuses a legacy link while AUTH_ALLOW_LINKS is off', async () => {
    await request(app).get(`/api/meetings/${meeting}`).set('authorization', `Bearer ${link()}`).expect(401);
  });

  it('accepts a legacy link, as a Member, while AUTH_ALLOW_LINKS is on', async () => {
    const on = createServer({ pool, authSecret: TEST_SECRET, allowLinks: true });
    await request(on).get(`/api/meetings/${meeting}`).set('authorization', `Bearer ${link()}`).expect(200);
    await request(on).put(`/api/meetings/${meeting}/agenda`).set('authorization', `Bearer ${link()}`).send({ items: ['Links'] }).expect(200);
  });

  it('stops minting links while AUTH_ALLOW_LINKS is off, and mints them while on', async () => {
    const off = await request(app).post('/api/links').set('authorization', `Bearer ${service()}`);
    expect(off.status).toBe(403);
    expect(off.body).toEqual({ error: 'links_disabled' });
    const on = createServer({ pool, authSecret: TEST_SECRET, allowLinks: true });
    await request(on).post('/api/links').set('authorization', `Bearer ${service()}`).expect(201);
  });

  it('keeps the worker’s service token working on the routes it uses', async () => {
    await request(app).post('/api/meetings').set('authorization', `Bearer ${service()}`).send({ orgId: orgA, title: 'From Discord' }).expect(201);
    await request(app).post(`/api/meetings/${meeting}/consent`).set('authorization', `Bearer ${service()}`).send({ messageId: 'm2' }).expect(204);
  });
});
```

- [ ] **Step 2: Run it to see it fail**

Run: `pnpm vitest run apps/api/test/accounts/role-matrix.test.ts`
Expected: FAIL — every `refused` case gets 200/404/409/501 instead of 403 (account tokens are currently read as service tokens), `refuses a legacy link while AUTH_ALLOW_LINKS is off` gets 200, `stops minting links` gets 201.

- [ ] **Step 3: Implement**

In `apps/api/src/server.ts`:

1. Line 25 `import { signJwt, verifyJwt } from './auth/jwt.js';` becomes `import { signJwt } from './auth/jwt.js';`, and add after it:

```ts
import { createAuthenticator, type Authenticator } from './auth/session.js';
import { checkRole, requireRole, type AuthedRequest } from './auth/roles.js';
```

2. Add to `ServerDeps`, before its closing brace (line 145):

```ts
  /**
   * Legacy `#t=` viewer links keep working while true. Defaults to AUTH_ALLOW_LINKS=on;
   * off unless set, now that accounts exist (spec §1 Enforcement, Rollout).
   */
  allowLinks?: boolean;
  /** Shared with the socket gateway so one cache serves both doors; built from authSecret when absent. */
  authenticator?: Authenticator;
```

3. Replace lines 316-339 (from `const authSecret = deps.authSecret ?? process.env.AUTH_JWT_SECRET;` through the closing `});` of the `app.use((req: Request & { orgId?: string; role?: string }, …)` middleware) with:

```ts
  const secret = deps.authSecret ?? process.env.AUTH_JWT_SECRET ?? '';
  const authOn = secret !== '';
  const allowLinks = deps.allowLinks ?? process.env.AUTH_ALLOW_LINKS === 'on';
  const authenticator: Authenticator | null = authOn
    ? (deps.authenticator ?? createAuthenticator({ secret, allowLinks, ...(deps.pool ? { pool: deps.pool } : {}) }))
    : null;

  app.use((req: AuthedRequest, res: Response, next: NextFunction) => {
    if (authenticator === null) {
      next();
      return;
    }
    const header = req.headers.authorization ?? '';
    const token = header.startsWith('Bearer ') ? header.slice('Bearer '.length) : '';
    // then(ok, err) rather than .catch: an error thrown by a later handler must not be
    // answered here with a 401 after that handler has already replied.
    authenticator.authenticate(token).then(
      (result) => {
        if (!result.ok) {
          // The reason goes to the log, not the response: telling a caller whether a
          // token expired or was revoked is telling them how close they got.
          console.warn(JSON.stringify({ msg: 'rejected request', reason: result.reason }));
          res.status(401).json({ error: 'unauthorized' });
          return;
        }
        const p = result.principal;
        req.principal = p;
        req.orgId = p.orgId;
        req.role = p.kind === 'service' ? 'service' : p.kind === 'link' ? 'viewer' : p.role;
        next();
      },
      () => res.status(401).json({ error: 'unauthorized' }),
    );
  });
```

4. Replace `/api/links` (lines 367-383) with:

```ts
  app.post('/api/links', (req, res) => {
    if (!authOn) {
      res.status(501).json({ error: 'auth_not_configured' });
      return;
    }
    if (!allowLinks) {
      res.status(403).json({ error: 'links_disabled' });
      return;
    }
    if (!serviceOnly(req, res)) return;
    const org = orgOf(req);
    if (org === null) {
      res.status(401).json({ error: 'unauthorized' });
      return;
    }
    const token = signJwt({ org, sub: 'link', role: 'viewer' }, secret, LINK_TTL_SECONDS);
    res.status(201).json({
      token,
      expiresAt: new Date(Date.now() + LINK_TTL_SECONDS * 1000).toISOString(),
    });
  });
```

(After this, `grep -n authSecret apps/api/src/server.ts` shows only the `ServerDeps` field and `deps.authSecret`.)

5. Insert the role guard as the second argument of each route (original line numbers; only the first line of each changes):

```ts
app.post('/api/search', requireRole('viewer'), (req, res) => {                       // line 385
app.post('/api/meetings/:id/tickets', requireRole('member'), (req, res) => {         // line 489
app.post('/api/meetings/:id/tickets/all', requireRole('member'), (req, res) => {     // line 512
app.post('/api/brief', requireRole('viewer'), (req, res) => {                        // line 536
app.put('/api/meetings/:id/agenda', requireRole('member'), (req, res) => {           // line 566
app.patch('/api/meetings/:id/type', requireRole('member'), (req, res) => {           // line 596
app.post('/api/meetings/:id/consent', requireRole('member'), (req, res) => {         // line 616
app.post('/api/ask', requireRole('viewer'), (req, res) => {                          // line 641
app.patch('/api/action-items/:id', requireRole('member'), (req, res) => {            // line 687
app.post('/api/study/sessions', requireRole('viewer'), (req, res) => {               // line 747
app.post('/api/study/sessions/:id/events', requireRole('viewer'), (req, res) => {    // line 758
app.post('/api/study/sessions/:id/finish', requireRole('viewer'), (req, res) => {    // line 769
app.post('/api/meetings/:id/consume', requireRole('member'), (req, res) => {         // line 783
app.post('/api/meetings/:id/close', requireRole('member'), (req, res) => {           // line 800
```

6. In `POST /api/meetings`, directly after line 430 (`if (meetingUrl === undefined && !serviceOnly(req, res)) return;`) add:

```ts
      // Adding the bot to a call is a Member's action (spec role matrix).
      if (meetingUrl !== undefined && !checkRole(req, res, 'member')) return;
```

7. Line 678 becomes:

```ts
    mountDocumentRoutes(app, { pool, ingest: deps.documents, orgOf, requireWrite: requireRole('member') });
```

In `apps/api/src/routes/documents.ts`, line 1 becomes:

```ts
import express, { type Express, type NextFunction, type Request, type RequestHandler, type Response } from 'express';
```

lines 8-11 become:

```ts
export function mountDocumentRoutes(
  app: Express,
  d: {
    pool: Pool;
    ingest: DocumentIngest | undefined;
    orgOf: (req: Request) => string | null;
    /** Upload and delete are a Member's (spec role matrix); reads are anyone's in the team. */
    requireWrite?: RequestHandler;
  },
): void {
  const write: RequestHandler = d.requireWrite ?? ((_req, _res, next) => next());
```

and the two mutating routes become `app.post('/api/documents', write, raw, (req, res) => {` (line 32) and `app.delete('/api/documents/:id', write, (req, res) => {` (line 72).

8. Existing tests that use legacy viewer tokens opt in to links (Git Bash, repo root):

```bash
sed -i 's/authSecret: SECRET\([ ,}]\)/authSecret: SECRET, allowLinks: true\1/g' apps/api/test/auth.test.ts apps/api/test/brief-endpoint.test.ts
sed -i 's/authSecret: AUTH\([ ,}]\)/authSecret: AUTH, allowLinks: true\1/g' apps/api/test/platforms-endpoint.test.ts apps/api/test/tickets-endpoint.test.ts
```

- [ ] **Step 4: Run the tests to see them pass**

Run: `pnpm vitest run apps/api/test/accounts/role-matrix.test.ts apps/api/test/auth.test.ts apps/api/test/brief-endpoint.test.ts apps/api/test/platforms-endpoint.test.ts apps/api/test/tickets-endpoint.test.ts apps/api/test/documents-endpoint.test.ts apps/api/test/analytics-endpoint.test.ts apps/api/test/server.test.ts; pnpm --filter @clausetrace/api typecheck`
Expected: PASS — `role-matrix.test.ts` 67 tests (15 rows × 4 roles + 7), every existing file green; typecheck exits 0.

- [ ] **Step 5: Commit**

```bash
git add apps/api/src/server.ts apps/api/src/routes/documents.ts apps/api/test/accounts/role-matrix.test.ts apps/api/test/auth.test.ts apps/api/test/brief-endpoint.test.ts apps/api/test/platforms-endpoint.test.ts apps/api/test/tickets-endpoint.test.ts
git commit -m "feat(api): every mutating route checks the caller's role; legacy links only while AUTH_ALLOW_LINKS=on" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

## Task 5: Sign-in endpoints (status, login with rate limit, me, profile, password)

**Files:**
- Create: `apps/api/src/auth/rate-limit.ts`, `apps/api/src/routes/accounts.ts`
- Modify: `apps/api/src/server.ts` — imports, `ServerDeps`, line 171 (`const app = express();`), and around the middleware written in Task 4
- Test: `apps/api/test/auth/rate-limit.test.ts`, `apps/api/test/accounts/auth-endpoints.test.ts`

**Interfaces:**
- Consumes: `signJwt` (`auth/jwt.ts`); `hashPassword`, `verifyPassword`, `passwordProblem` (Task 1); `principalOf`, `Principal`, `Role` (Task 1); `Authenticator` (Task 3); `findUserByEmail`, `firstMembership`, `getMembershipAuth`, `getOrgName`, `getUser`, `setMemberAliases`, `setPassword`, `setUserName` (Task 2); `secret`, `authenticator` from Task 4's `createServer`.
- Produces:
  - `createRateLimiter(opts: { limit: number; windowMs: number; now?: () => number }): RateLimiter` with `RateLimiter.hit(key: string): boolean`; `LOGIN_LIMIT = 5`, `LOGIN_WINDOW_MS = 60_000`
  - `SESSION_TTL_SECONDS`, `LOGIN_FAILED`, `interface AccountRouteDeps { pool: Pool; secret: string; authenticator: Authenticator | null; webUrl: string; loginLimiter?: RateLimiter; onMemberRemoved?: (userId: string, orgId: string) => void }`, `interface MeBody { user: { id; email; name }; team: { id; name }; role: Role; aliases: string[] }`, `interface SessionBody extends MeBody { token: string }`
  - `meBody(pool, userId, orgId): Promise<MeBody | null>`, `issueSession(pool, secret, userId, orgId): Promise<SessionBody | null>`, `accountOf(req, res): (Principal & { userId: string }) | null`
  - `mountPublicAccountRoutes(app, deps)`: `GET /api/auth/status` → `{ accounts: boolean }`; `POST /api/auth/login {email, password, orgId?}` → `SessionBody` | 401 `{ error: 'invalid_credentials', message: LOGIN_FAILED }` | 429 `{ error: 'too_many_attempts', message }`
  - `mountAccountRoutes(app, deps)`: `GET /api/auth/me` → `MeBody`; `PATCH /api/me {name?, aliases?}` → `MeBody`; `POST /api/me/password {current, next}` → `{ token }` | 403 `wrong_password` | 400 `weak_password`; every account path → 501 `auth_not_configured` when auth is off
  - `ServerDeps.webUrl?: string` (default `WEB_URL` → `PUBLIC_URL` → `http://localhost:5173`), `ServerDeps.onMemberRemoved?: (userId: string, orgId: string) => void`; `accountDeps: AccountRouteDeps | null` inside `createServer` (Task 6 mounts its routes with it)

- [ ] **Step 1: Write the failing tests**

`apps/api/test/auth/rate-limit.test.ts`:

```ts
import { describe, it, expect } from 'vitest';
import { createRateLimiter, LOGIN_LIMIT, LOGIN_WINDOW_MS } from '../../src/auth/rate-limit.js';

describe('createRateLimiter', () => {
  it('allows `limit` hits per key per window, then refuses until the window moves on', () => {
    let t = 0;
    const limiter = createRateLimiter({ limit: 5, windowMs: 60_000, now: () => t });
    for (let i = 0; i < 5; i += 1) expect(limiter.hit('1.2.3.4|a@b.c')).toBe(true);
    expect(limiter.hit('1.2.3.4|a@b.c')).toBe(false);
    expect(limiter.hit('1.2.3.4|other@b.c')).toBe(true);
    t += 60_000;
    expect(limiter.hit('1.2.3.4|a@b.c')).toBe(true);
  });

  it('uses the spec’s numbers for login: 5 a minute', () => {
    expect(LOGIN_LIMIT).toBe(5);
    expect(LOGIN_WINDOW_MS).toBe(60_000);
  });
});
```

`apps/api/test/accounts/auth-endpoints.test.ts`:

```ts
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import type { Express } from 'express';
import type { Pool } from 'pg';
import { createPool } from '../../src/db/pool.js';
import { runMigrations } from '../../src/db/migrate.js';
import { createOrg } from '../../src/db/meetings.js';
import { signJwt, verifyJwt } from '../../src/auth/jwt.js';
import { addMembership, createUser } from '../../src/db/accounts.js';
import { createServer } from '../../src/server.js';
import { LOGIN_FAILED } from '../../src/routes/accounts.js';
import { makeMember, TEST_PASSWORD, TEST_SECRET } from '../helpers/accounts.js';

let pool: Pool;
let org: string;
const app = (): Express => createServer({ pool, authSecret: TEST_SECRET, allowLinks: false });
const login = (server: Express, email: string, password: string, ip: string) =>
  request(server).post('/api/auth/login').set('x-forwarded-for', ip).send({ email, password });
const bearer = (token: string) => `Bearer ${token}`;

beforeAll(async () => {
  pool = createPool();
  await runMigrations(pool);
  org = await createOrg(pool, 'login-org');
});
afterAll(async () => {
  await pool.end();
});

describe('GET /api/auth/status', () => {
  it('says whether accounts are on, before any token', async () => {
    expect((await request(app()).get('/api/auth/status').expect(200)).body).toEqual({ accounts: true });
    expect((await request(createServer({ pool })).get('/api/auth/status').expect(200)).body).toEqual({ accounts: false });
  });

  it('answers 501 to sign-in when auth is off: there is nothing to sign with', async () => {
    await request(createServer({ pool })).post('/api/auth/login').send({ email: 'a@b.co', password: 'whatever-at-all' }).expect(501);
    await request(createServer({ pool })).get('/api/auth/me').expect(501);
  });
});

describe('POST /api/auth/login', () => {
  it('signs a member in with a 7-day account token, whatever the email’s case', async () => {
    const m = await makeMember(pool, org, 'admin', { name: 'Ada' });
    const res = await login(app(), m.email.toUpperCase(), TEST_PASSWORD, '198.51.100.1').expect(200);
    expect(res.body).toMatchObject({
      user: { id: m.userId, email: m.email, name: 'Ada' },
      team: { id: org, name: 'login-org' },
      role: 'admin',
      aliases: [],
    });
    const verified = verifyJwt(res.body.token, TEST_SECRET);
    expect(verified.ok && verified.claims).toMatchObject({ org, sub: m.userId, role: 'admin', tv: 0, kind: 'user' });
    const days = ((verified.ok ? verified.claims.exp! : 0) * 1000 - Date.now()) / 86_400_000;
    expect(days).toBeGreaterThan(6.99);
    expect(days).toBeLessThanOrEqual(7);
  });

  it('gives one generic answer for a wrong password, an unknown email, no password yet and a disabled user', async () => {
    const m = await makeMember(pool, org, 'member');
    const noPassword = await createUser(pool, { email: `nopass-${Date.now()}@test.local`, name: '', passwordHash: null });
    await addMembership(pool, { userId: noPassword.id, orgId: org, role: 'member' });
    const disabled = await makeMember(pool, org, 'member');
    await pool.query('update users set disabled_at = now() where id = $1', [disabled.userId]);
    const server = app();
    const attempts: Array<[string, string, string]> = [
      [m.email, 'wrong-password-1', '198.51.100.2'],
      ['nobody-here@test.local', TEST_PASSWORD, '198.51.100.3'],
      [noPassword.email, TEST_PASSWORD, '198.51.100.4'],
      [disabled.email, TEST_PASSWORD, '198.51.100.5'],
    ];
    for (const [email, password, ip] of attempts) {
      const res = await login(server, email, password, ip);
      expect(res.status).toBe(401);
      expect(res.body).toEqual({ error: 'invalid_credentials', message: LOGIN_FAILED });
    }
  });

  it('allows 5 attempts a minute per IP and email, then refuses even the right password', async () => {
    const m = await makeMember(pool, org, 'member');
    const server = app();
    for (let i = 0; i < 5; i += 1) await login(server, m.email, 'wrong-password-1', '198.51.100.9').expect(401);
    const sixth = await login(server, m.email, TEST_PASSWORD, '198.51.100.9');
    expect(sixth.status).toBe(429);
    expect(sixth.body.error).toBe('too_many_attempts');
    await login(server, m.email, TEST_PASSWORD, '203.0.113.7').expect(200);
  });

  it('signs in to the team the request names when the person is in several', async () => {
    const second = await createOrg(pool, 'login-second');
    const m = await makeMember(pool, org, 'member');
    await addMembership(pool, { userId: m.userId, orgId: second, role: 'viewer' });
    const res = await request(app())
      .post('/api/auth/login')
      .set('x-forwarded-for', '198.51.100.20')
      .send({ email: m.email, password: TEST_PASSWORD, orgId: second })
      .expect(200);
    expect(res.body).toMatchObject({ team: { id: second, name: 'login-second' }, role: 'viewer' });
  });
});

describe('GET /api/auth/me and PATCH /api/me', () => {
  it('returns the person, the team, the role and the aliases', async () => {
    const m = await makeMember(pool, org, 'viewer', { name: 'Vik' });
    const res = await request(app()).get('/api/auth/me').set('authorization', bearer(m.token)).expect(200);
    expect(res.body).toEqual({
      user: { id: m.userId, email: m.email, name: 'Vik' },
      team: { id: org, name: 'login-org' },
      role: 'viewer',
      aliases: [],
    });
  });

  it('refuses a service token: it is not an account', async () => {
    const service = signJwt({ org, sub: 'ingest-worker', role: 'service' }, TEST_SECRET, 60);
    const res = await request(app()).get('/api/auth/me').set('authorization', bearer(service));
    expect(res.status).toBe(403);
    expect(res.body.error).toBe('not_an_account');
  });

  it('lets a person change their own name and aliases', async () => {
    const m = await makeMember(pool, org, 'viewer');
    const res = await request(app())
      .patch('/api/me')
      .set('authorization', bearer(m.token))
      .send({ name: 'Priya S', aliases: ['Speaker 1', 'PS', 'ps'] })
      .expect(200);
    expect(res.body).toMatchObject({ user: { name: 'Priya S' }, aliases: ['Speaker 1', 'PS'] });
  });
});

describe('POST /api/me/password', () => {
  it('refuses a wrong current password with a 403, which does not sign the person out', async () => {
    const m = await makeMember(pool, org, 'member');
    const res = await request(app())
      .post('/api/me/password')
      .set('authorization', bearer(m.token))
      .send({ current: 'not-my-password', next: 'a-brand-new-password' });
    expect(res.status).toBe(403);
    expect(res.body.error).toBe('wrong_password');
  });

  it('refuses a new password under 10 characters', async () => {
    const m = await makeMember(pool, org, 'member');
    const res = await request(app())
      .post('/api/me/password')
      .set('authorization', bearer(m.token))
      .send({ current: TEST_PASSWORD, next: 'short' });
    expect(res.status).toBe(400);
    expect(res.body).toEqual({ error: 'weak_password', message: 'Use at least 10 characters.' });
  });

  it('changes the password, returns a fresh token, and revokes the old one at once', async () => {
    const m = await makeMember(pool, org, 'member');
    const server = app();
    await request(server).get('/api/auth/me').set('authorization', bearer(m.token)).expect(200);
    const res = await request(server)
      .post('/api/me/password')
      .set('authorization', bearer(m.token))
      .send({ current: TEST_PASSWORD, next: 'a-brand-new-password' })
      .expect(200);
    await request(server).get('/api/auth/me').set('authorization', bearer(m.token)).expect(401);
    await request(server).get('/api/auth/me').set('authorization', bearer(res.body.token)).expect(200);
    await login(server, m.email, 'a-brand-new-password', '198.51.100.30').expect(200);
  });
});
```

- [ ] **Step 2: Run them to see them fail**

Run: `pnpm vitest run apps/api/test/auth/rate-limit.test.ts apps/api/test/accounts/auth-endpoints.test.ts`
Expected: FAIL — `Failed to load url ../../src/auth/rate-limit.js` and `Failed to load url ../../src/routes/accounts.js`.

- [ ] **Step 3: Implement**

`apps/api/src/auth/rate-limit.ts`:

```ts
export interface RateLimiter {
  /** Records an attempt; false when the key has used up its window. */
  hit(key: string): boolean;
}

export const LOGIN_LIMIT = 5;
export const LOGIN_WINDOW_MS = 60_000;

/** In-process and sliding: one api process serves a deployment, so no store is needed. */
export function createRateLimiter(opts: { limit: number; windowMs: number; now?: () => number }): RateLimiter {
  const now = opts.now ?? Date.now;
  const hits = new Map<string, number[]>();
  return {
    hit(key) {
      const t = now();
      const recent = (hits.get(key) ?? []).filter((at) => t - at < opts.windowMs);
      if (recent.length >= opts.limit) {
        hits.set(key, recent);
        return false;
      }
      recent.push(t);
      hits.set(key, recent);
      // Bounded memory under a spray of distinct keys: drop keys whose window has passed.
      if (hits.size > 10_000) {
        for (const [k, at] of hits) if (at.every((x) => t - x >= opts.windowMs)) hits.delete(k);
      }
      return true;
    },
  };
}
```

`apps/api/src/routes/accounts.ts`:

```ts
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
const TOO_MANY = 'Too many attempts. Wait a minute and try again.';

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

const LoginSchema = z.object({
  email: z.string().trim().min(3).max(320),
  password: z.string().min(1).max(1000),
  orgId: z.string().uuid().optional(),
});

/** Mounted before the token check: signing in is how a person gets a token. */
export function mountPublicAccountRoutes(app: Express, deps: AccountRouteDeps): void {
  const limiter = deps.loginLimiter ?? createRateLimiter({ limit: LOGIN_LIMIT, windowMs: LOGIN_WINDOW_MS });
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
    })().catch(() => res.status(500).json({ error: 'login_failed' }));
  });
}

const ProfileSchema = z
  .object({
    name: z.string().trim().min(1).max(100).optional(),
    aliases: z.array(z.string().max(80)).max(20).optional(),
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
      .catch(() => res.status(500).json({ error: 'read_failed' }));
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
    })().catch(() => res.status(500).json({ error: 'update_failed' }));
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
      res.json({ token: session!.token });
    })().catch(() => res.status(500).json({ error: 'password_failed' }));
  });
}
```

In `apps/api/src/server.ts`:

1. Add the import after the Task 4 imports:

```ts
import { mountAccountRoutes, mountPublicAccountRoutes, type AccountRouteDeps } from './routes/accounts.js';
```

2. Add to `ServerDeps`:

```ts
  /** Base of invite and set-password links. Defaults to WEB_URL, then PUBLIC_URL, then the Vite dev server. */
  webUrl?: string;
  /** A member was removed from a team: index.ts closes their sockets for it. */
  onMemberRemoved?: (userId: string, orgId: string) => void;
```

3. Directly after line 171 (`const app = express();`) add:

```ts
  // Caddy (and the docker network) sit in front in production; req.ip must be the
  // browser's address for the login rate limit, not the proxy's.
  app.set('trust proxy', 'loopback, uniquelocal');
```

4. Between the `const authenticator …` declaration and the `app.use((req: AuthedRequest, …)` middleware (both from Task 4) add:

```ts
  const accountDeps: AccountRouteDeps | null = deps.pool
    ? {
        pool: deps.pool,
        secret,
        authenticator,
        webUrl: deps.webUrl ?? process.env.WEB_URL ?? process.env.PUBLIC_URL ?? 'http://localhost:5173',
        ...(deps.onMemberRemoved ? { onMemberRemoved: deps.onMemberRemoved } : {}),
      }
    : null;
  // Before the token check: signing in is how a person gets a token.
  if (accountDeps !== null) mountPublicAccountRoutes(app, accountDeps);
```

5. Directly after the middleware's closing `});` (before `const serviceOnly = …`) add:

```ts
  if (accountDeps !== null) mountAccountRoutes(app, accountDeps);
```

- [ ] **Step 4: Run the tests to see them pass**

Run: `pnpm vitest run apps/api/test/auth/rate-limit.test.ts apps/api/test/accounts/auth-endpoints.test.ts apps/api/test/accounts/role-matrix.test.ts apps/api/test/auth.test.ts; pnpm --filter @clausetrace/api typecheck`
Expected: PASS — rate-limit 2 tests, auth-endpoints 12 tests, role-matrix and auth still green; typecheck exits 0.

- [ ] **Step 5: Commit**

```bash
git add apps/api/src/auth/rate-limit.ts apps/api/src/routes/accounts.ts apps/api/src/server.ts apps/api/test/auth/rate-limit.test.ts apps/api/test/accounts/auth-endpoints.test.ts
git commit -m "feat(api): email and password sign-in with a 5-a-minute limit, profile and password change" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

## Task 6: Invites, members, reset links and team rename (last-Owner invariant over HTTP)

**Files:**
- Create: `apps/api/src/routes/team.ts`
- Modify: `apps/api/src/server.ts` (import + two mount lines next to Task 5's)
- Test: `apps/api/test/accounts/team-endpoints.test.ts`

**Interfaces:**
- Consumes: `AccountRouteDeps`, `issueSession`, `accountOf` (Task 5); `hashPassword`, `verifyPassword`, `passwordProblem`, `requireRole`, `INVITABLE_ROLES`, `ROLES`, `accountLink` (Task 1); `claimInvite`, `consumePasswordLink`, `createInvite`, `createPasswordLink`, `findInvite`, `findPasswordLink`, `findUserByEmail`, `getMember`, `getMembershipAuth`, `listMembers`, `listPendingInvites`, `removeMember`, `renameOrg`, `revokeInvite`, `changeMemberRole`, `setMemberAliases` (Task 2).
- Produces:
  - Constants `INVITE_GONE`, `LINK_GONE`, `LAST_OWNER`, `OWNER_ONLY`
  - `mountPublicTeamRoutes(app: Express, deps: AccountRouteDeps): void`:
    - `GET /api/invites/:token` → `{ team, role, email, expiresAt }` | 410 `{ error: 'invite_invalid', message: INVITE_GONE }`
    - `POST /api/invites/:token/accept {name, password}` → `SessionBody` | 410 | 400 `weak_password` | 403 `wrong_password` (email already has an account and the password is not its password)
    - `GET /api/password-links/:token` → `{ team, email, name }` | 410 `{ error: 'link_invalid', message: LINK_GONE }`
    - `POST /api/password-links/:token {password, name?}` → `SessionBody` | 410 | 400
  - `mountTeamRoutes(app: Express, deps: AccountRouteDeps): void`:
    - `POST /api/invites {email, role: 'admin'|'member'|'viewer'}` (Admin+) → 201 `{ id, link, expiresAt }` | 409 `already_member`
    - `GET /api/invites` (Admin+) → `PendingInvite[]`; `DELETE /api/invites/:id` (Admin+) → 204 | 404
    - `GET /api/members` (any role) → `MemberRow[]`
    - `PATCH /api/members/:userId {role?, aliases?}` (Admin+; Owner-only when the target is or becomes an Owner) → `MemberRow` | 409 `last_owner` | 403
    - `DELETE /api/members/:userId` (Admin+; Owner-only for an Owner) → 204, invalidates the cache and calls `deps.onMemberRemoved(userId, orgId)`
    - `POST /api/members/:userId/reset-link` (Admin+; Owner-only for an Owner) → 201 `{ link, expiresAt }`
    - `PATCH /api/team {name}` (Owner) → `{ id, name }`

- [ ] **Step 1: Write the failing test**

`apps/api/test/accounts/team-endpoints.test.ts`:

```ts
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import { randomUUID } from 'node:crypto';
import type { Express } from 'express';
import type { Pool } from 'pg';
import { createPool } from '../../src/db/pool.js';
import { runMigrations } from '../../src/db/migrate.js';
import { createMeeting, createOrg } from '../../src/db/meetings.js';
import { createServer } from '../../src/server.js';
import { INVITE_GONE, LAST_OWNER, LINK_GONE, OWNER_ONLY } from '../../src/routes/team.js';
import { makeMember, TEST_PASSWORD, TEST_SECRET, type TestMember } from '../helpers/accounts.js';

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

    expect((await request(server).get(`/api/invites/${token}`).expect(200)).body).toMatchObject({ team: 'team-invite', role: 'member', email });
    const pending = await request(server).get('/api/invites').set('authorization', bearer(t.admin)).expect(200);
    expect(pending.body.map((i: { email: string }) => i.email)).toContain(email);

    const accepted = await request(server).post(`/api/invites/${token}/accept`).send({ name: 'Nia', password: TEST_PASSWORD }).expect(200);
    expect(accepted.body).toMatchObject({ user: { email, name: 'Nia' }, team: { id: t.org }, role: 'member' });
    await request(server).get('/api/auth/me').set('authorization', bearer(accepted.body.token)).expect(200);

    const again = await request(server).post(`/api/invites/${token}/accept`).send({ name: 'Nia', password: TEST_PASSWORD });
    expect(again.status).toBe(410);
    expect(again.body).toEqual({ error: 'invite_invalid', message: INVITE_GONE });
    await request(server).get(`/api/invites/${token}`).expect(410);
  });

  it('an expired or cancelled invite is gone', async () => {
    const t = await team('team-invite-dead');
    const server = app();
    const expired = await request(server).post('/api/invites').set('authorization', bearer(t.admin)).send({ email: newEmail(), role: 'viewer' }).expect(201);
    await pool.query(`update invites set expires_at = now() - interval '1 second' where id = $1`, [expired.body.id]);
    await request(server).get(`/api/invites/${tokenOf(expired.body.link, 'invite')}`).expect(410);

    const cancelled = await request(server).post('/api/invites').set('authorization', bearer(t.admin)).send({ email: newEmail(), role: 'viewer' }).expect(201);
    await request(server).delete(`/api/invites/${cancelled.body.id}`).set('authorization', bearer(t.admin)).expect(204);
    await request(server).post(`/api/invites/${tokenOf(cancelled.body.link, 'invite')}/accept`).send({ name: 'X', password: TEST_PASSWORD }).expect(410);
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
    const wrong = await request(server).post(`/api/invites/${token}/accept`).send({ name: 'Ignored', password: 'not-the-password' });
    expect(wrong.status).toBe(403);
    expect(wrong.body.error).toBe('wrong_password');
    const ok = await request(server).post(`/api/invites/${token}/accept`).send({ name: 'Ignored', password: TEST_PASSWORD }).expect(200);
    expect(ok.body).toMatchObject({ user: { id: existing.userId }, team: { id: t.org }, role: 'viewer' });
  });

  it('refuses a password under 10 characters', async () => {
    const t = await team('team-invite-weak');
    const server = app();
    const created = await request(server).post('/api/invites').set('authorization', bearer(t.admin)).send({ email: newEmail(), role: 'member' }).expect(201);
    const res = await request(server).post(`/api/invites/${tokenOf(created.body.link, 'invite')}/accept`).send({ name: 'Short', password: 'short' });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('weak_password');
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
    expect((await request(server).get(`/api/password-links/${token}`).expect(200)).body).toMatchObject({ team: 'team-reset', email: m.email });

    const set = await request(server).post(`/api/password-links/${token}`).send({ password: 'a-whole-new-password' }).expect(200);
    expect(set.body.user.id).toBe(m.userId);
    await request(server).get('/api/auth/me').set('authorization', bearer(m)).expect(401);
    await request(server).post('/api/auth/login').set('x-forwarded-for', '198.51.100.40').send({ email: m.email, password: 'a-whole-new-password' }).expect(200);

    const reuse = await request(server).post(`/api/password-links/${token}`).send({ password: 'yet-another-password' });
    expect(reuse.status).toBe(410);
    expect(reuse.body).toEqual({ error: 'link_invalid', message: LINK_GONE });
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
```

- [ ] **Step 2: Run it to see it fail**

Run: `pnpm vitest run apps/api/test/accounts/team-endpoints.test.ts`
Expected: FAIL — `Failed to load url ../../src/routes/team.js`.

- [ ] **Step 3: Implement**

`apps/api/src/routes/team.ts`:

```ts
import type { Express, Response } from 'express';
import { z } from 'zod';
import { hashPassword, passwordProblem, verifyPassword } from '../auth/password.js';
import { INVITABLE_ROLES, requireRole, ROLES } from '../auth/roles.js';
import { accountLink } from '../auth/tokens.js';
import {
  changeMemberRole,
  claimInvite,
  consumePasswordLink,
  createInvite,
  createPasswordLink,
  findInvite,
  findPasswordLink,
  findUserByEmail,
  getMember,
  getMembershipAuth,
  listMembers,
  listPendingInvites,
  removeMember,
  renameOrg,
  revokeInvite,
  setMemberAliases,
} from '../db/accounts.js';
import { accountOf, issueSession, type AccountRouteDeps } from './accounts.js';

export const INVITE_GONE = 'This invite has expired or was already used. Ask your admin for a new link.';
export const LINK_GONE = 'This link has expired or was already used. Ask your admin for a new link.';
export const LAST_OWNER = 'A team needs at least one Owner. Make someone else Owner first.';
export const OWNER_ONLY = 'Only an Owner can make or change an Owner.';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const AcceptSchema = z.object({ name: z.string().trim().min(1).max(100), password: z.string().max(1000) });
const SetPasswordSchema = z.object({ password: z.string().max(1000), name: z.string().trim().min(1).max(100).optional() });
const InviteSchema = z.object({ email: z.string().trim().email().max(320), role: z.enum(INVITABLE_ROLES) });
const MemberPatchSchema = z
  .object({ role: z.enum(ROLES).optional(), aliases: z.array(z.string().max(80)).max(20).optional() })
  .refine((b) => b.role !== undefined || b.aliases !== undefined);
const TeamSchema = z.object({ name: z.string().trim().min(1).max(100) });

/** Mounted before the token check: the person opening an invite has no token yet. */
export function mountPublicTeamRoutes(app: Express, deps: AccountRouteDeps): void {
  const off = (res: Response): boolean => {
    if (deps.secret !== '') return false;
    res.status(501).json({ error: 'auth_not_configured' });
    return true;
  };
  const gone = (res: Response): void => {
    res.status(410).json({ error: 'invite_invalid', message: INVITE_GONE });
  };
  const linkGone = (res: Response): void => {
    res.status(410).json({ error: 'link_invalid', message: LINK_GONE });
  };

  app.get('/api/invites/:token', (req, res) => {
    if (off(res)) return;
    void findInvite(deps.pool, req.params.token)
      .then((invite) =>
        invite === null ? gone(res) : res.json({ team: invite.teamName, role: invite.role, email: invite.email, expiresAt: invite.expiresAt }),
      )
      .catch(() => res.status(500).json({ error: 'read_failed' }));
  });

  app.post('/api/invites/:token/accept', (req, res) => {
    if (off(res)) return;
    const parsed = AcceptSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'invalid_body' });
      return;
    }
    const problem = passwordProblem(parsed.data.password);
    if (problem !== null) {
      res.status(400).json({ error: 'weak_password', message: problem });
      return;
    }
    void (async () => {
      const invite = await findInvite(deps.pool, req.params.token);
      if (invite === null) {
        gone(res);
        return;
      }
      const existing = await findUserByEmail(deps.pool, invite.email);
      if (
        existing !== null &&
        (existing.passwordHash === null || !(await verifyPassword(parsed.data.password, existing.passwordHash)))
      ) {
        res.status(403).json({ error: 'wrong_password', message: 'This email already has a ClauseTrace account. Use its password to join.' });
        return;
      }
      const claimed = await claimInvite(
        deps.pool,
        invite.id,
        existing !== null
          ? { userId: existing.id }
          : { name: parsed.data.name, passwordHash: await hashPassword(parsed.data.password) },
      );
      if (claimed === null) {
        gone(res);
        return;
      }
      res.json(await issueSession(deps.pool, deps.secret, claimed.userId, claimed.orgId));
    })().catch(() => res.status(500).json({ error: 'accept_failed' }));
  });

  app.get('/api/password-links/:token', (req, res) => {
    if (off(res)) return;
    void findPasswordLink(deps.pool, req.params.token)
      .then((link) => (link === null ? linkGone(res) : res.json({ team: link.teamName, email: link.email, name: link.name })))
      .catch(() => res.status(500).json({ error: 'read_failed' }));
  });

  app.post('/api/password-links/:token', (req, res) => {
    if (off(res)) return;
    const parsed = SetPasswordSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'invalid_body' });
      return;
    }
    const problem = passwordProblem(parsed.data.password);
    if (problem !== null) {
      res.status(400).json({ error: 'weak_password', message: problem });
      return;
    }
    void (async () => {
      const used = await consumePasswordLink(deps.pool, req.params.token, {
        passwordHash: await hashPassword(parsed.data.password),
        ...(parsed.data.name !== undefined ? { name: parsed.data.name } : {}),
      });
      if (used === null) {
        linkGone(res);
        return;
      }
      deps.authenticator?.invalidateUser(used.userId);
      res.json(await issueSession(deps.pool, deps.secret, used.userId, used.orgId));
    })().catch(() => res.status(500).json({ error: 'set_password_failed' }));
  });
}

/** Mounted after the token check. */
export function mountTeamRoutes(app: Express, deps: AccountRouteDeps): void {
  if (deps.secret === '') return;
  const invalidate = (userId: string): void => deps.authenticator?.invalidateUser(userId);
  const notFound = (res: Response): void => {
    res.status(404).json({ error: 'not_found' });
  };

  app.post('/api/invites', requireRole('admin'), (req, res) => {
    const who = accountOf(req, res);
    if (who === null) return;
    const parsed = InviteSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'invalid_body' });
      return;
    }
    const { email, role } = parsed.data;
    void (async () => {
      const existing = await findUserByEmail(deps.pool, email);
      if (existing !== null && (await getMembershipAuth(deps.pool, existing.id, who.orgId)) !== null) {
        res.status(409).json({ error: 'already_member', reason: 'That person is already in the team.' });
        return;
      }
      const invite = await createInvite(deps.pool, { orgId: who.orgId, email, role, invitedBy: who.userId });
      // The only time the token exists outside this request: the admin copies the link now.
      res.status(201).json({ id: invite.id, link: accountLink(deps.webUrl, 'invite', invite.token), expiresAt: invite.expiresAt });
    })().catch(() => res.status(500).json({ error: 'invite_failed' }));
  });

  app.get('/api/invites', requireRole('admin'), (req, res) => {
    const who = accountOf(req, res);
    if (who === null) return;
    void listPendingInvites(deps.pool, who.orgId)
      .then((invites) => res.json(invites))
      .catch(() => res.status(500).json({ error: 'read_failed' }));
  });

  app.delete('/api/invites/:id', requireRole('admin'), (req, res) => {
    const who = accountOf(req, res);
    if (who === null) return;
    if (!UUID.test(req.params.id)) {
      notFound(res);
      return;
    }
    void revokeInvite(deps.pool, who.orgId, req.params.id)
      .then((ok) => (ok ? res.status(204).end() : notFound(res)))
      .catch(() => res.status(500).json({ error: 'revoke_failed' }));
  });

  app.get('/api/members', requireRole('viewer'), (req, res) => {
    const who = accountOf(req, res);
    if (who === null) return;
    void listMembers(deps.pool, who.orgId)
      .then((members) => res.json(members))
      .catch(() => res.status(500).json({ error: 'read_failed' }));
  });

  app.patch('/api/members/:userId', requireRole('admin'), (req, res) => {
    const who = accountOf(req, res);
    if (who === null) return;
    const parsed = MemberPatchSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'invalid_body' });
      return;
    }
    const userId = req.params.userId;
    if (!UUID.test(userId)) {
      notFound(res);
      return;
    }
    void (async () => {
      const target = await getMember(deps.pool, who.orgId, userId);
      if (target === null) {
        notFound(res);
        return;
      }
      const { role, aliases } = parsed.data;
      if (role !== undefined && role !== target.role) {
        if ((target.role === 'owner' || role === 'owner') && who.role !== 'owner') {
          res.status(403).json({ error: 'forbidden', reason: OWNER_ONLY });
          return;
        }
        const outcome = await changeMemberRole(deps.pool, who.orgId, userId, role);
        if (outcome === 'last_owner') {
          res.status(409).json({ error: 'last_owner', reason: LAST_OWNER });
          return;
        }
        if (outcome === 'not_found') {
          notFound(res);
          return;
        }
        invalidate(userId);
      }
      if (aliases !== undefined) await setMemberAliases(deps.pool, who.orgId, userId, aliases);
      res.json(await getMember(deps.pool, who.orgId, userId));
    })().catch(() => res.status(500).json({ error: 'update_failed' }));
  });

  app.delete('/api/members/:userId', requireRole('admin'), (req, res) => {
    const who = accountOf(req, res);
    if (who === null) return;
    const userId = req.params.userId;
    if (!UUID.test(userId)) {
      notFound(res);
      return;
    }
    void (async () => {
      const target = await getMember(deps.pool, who.orgId, userId);
      if (target === null) {
        notFound(res);
        return;
      }
      if (target.role === 'owner' && who.role !== 'owner') {
        res.status(403).json({ error: 'forbidden', reason: OWNER_ONLY });
        return;
      }
      const outcome = await removeMember(deps.pool, who.orgId, userId);
      if (outcome === 'last_owner') {
        res.status(409).json({ error: 'last_owner', reason: LAST_OWNER });
        return;
      }
      if (outcome === 'not_found') {
        notFound(res);
        return;
      }
      invalidate(userId);
      deps.onMemberRemoved?.(userId, who.orgId);
      res.status(204).end();
    })().catch(() => res.status(500).json({ error: 'remove_failed' }));
  });

  app.post('/api/members/:userId/reset-link', requireRole('admin'), (req, res) => {
    const who = accountOf(req, res);
    if (who === null) return;
    const userId = req.params.userId;
    if (!UUID.test(userId)) {
      notFound(res);
      return;
    }
    void (async () => {
      const target = await getMember(deps.pool, who.orgId, userId);
      if (target === null) {
        notFound(res);
        return;
      }
      if (target.role === 'owner' && who.role !== 'owner') {
        res.status(403).json({ error: 'forbidden', reason: OWNER_ONLY });
        return;
      }
      const link = await createPasswordLink(deps.pool, { userId, orgId: who.orgId, createdBy: who.userId });
      res.status(201).json({ link: accountLink(deps.webUrl, 'reset', link.token), expiresAt: link.expiresAt });
    })().catch(() => res.status(500).json({ error: 'reset_failed' }));
  });

  app.patch('/api/team', requireRole('owner'), (req, res) => {
    const who = accountOf(req, res);
    if (who === null) return;
    const parsed = TeamSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'invalid_body' });
      return;
    }
    void renameOrg(deps.pool, who.orgId, parsed.data.name)
      .then((ok) => (ok ? res.json({ id: who.orgId, name: parsed.data.name }) : notFound(res)))
      .catch(() => res.status(500).json({ error: 'rename_failed' }));
  });
}
```

In `apps/api/src/server.ts` add the import

```ts
import { mountPublicTeamRoutes, mountTeamRoutes } from './routes/team.js';
```

and extend the two mount lines from Task 5:

```ts
  if (accountDeps !== null) {
    mountPublicAccountRoutes(app, accountDeps);
    mountPublicTeamRoutes(app, accountDeps);
  }
```

```ts
  if (accountDeps !== null) {
    mountAccountRoutes(app, accountDeps);
    mountTeamRoutes(app, accountDeps);
  }
```

- [ ] **Step 4: Run the tests to see them pass**

Run: `pnpm vitest run apps/api/test/accounts apps/api/test/auth.test.ts; pnpm --filter @clausetrace/api typecheck`
Expected: PASS — `team-endpoints.test.ts` 15 tests, the other accounts files green; typecheck exits 0.

- [ ] **Step 5: Commit**

```bash
git add apps/api/src/routes/team.ts apps/api/src/server.ts apps/api/test/accounts/team-endpoints.test.ts
git commit -m "feat(api): invite links, team members, reset links and team rename, never leaving a team without an Owner" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

## Task 7: The socket door (handshake check, Member-only state changes, removal disconnects)

**Files:**
- Create: `apps/api/src/auth/socket.ts`
- Modify: `apps/api/src/socket/gateway.ts` — imports (lines 1-21), `GatewayDeps` (lines 47-60), `Gateway` (lines 62-71), `attachGateway` (lines 73-128, 197-207)
- Modify: `apps/api/src/index.ts` — line 16 (`verifyJwt` import), lines 461-529 (server construction, auth log, `authorise`)
- Test: `apps/api/test/socket/accounts-socket.test.ts`

**Interfaces:**
- Consumes: `Authenticator`, `createAuthenticator` (Task 3); `Principal`, `roleAtLeast` (Task 1); `getMeeting` (`db/meetings.ts`); `ServerDeps.authenticator`, `ServerDeps.allowLinks`, `ServerDeps.onMemberRemoved` (Tasks 4-5).
- Produces:
  - `interface SocketAuth { authenticate(token: string | null): Promise<Principal | null>; authorise(meetingId: string, token: string | null): Promise<boolean> }`, `createSocketAuth(pool: Pool, authenticator: Authenticator): SocketAuth`
  - `GatewayDeps.authenticate?: (token: string | null) => Promise<Principal | null>` — a refused handshake fails with `connect_error` message `'unauthorized'`
  - `meeting:setState` from a Viewer → `meeting:error { error: 'forbidden_role' }`
  - `Gateway.disconnectUser(userId: string, orgId: string): void` — server-side disconnect (`reason: 'io server disconnect'` on the client)

- [ ] **Step 1: Write the failing test**

`apps/api/test/socket/accounts-socket.test.ts`:

```ts
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createServer as createHttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Pool } from 'pg';
import { io as ioClient, type Socket } from 'socket.io-client';
import { createPool } from '../../src/db/pool.js';
import { runMigrations } from '../../src/db/migrate.js';
import { createMeeting, createOrg } from '../../src/db/meetings.js';
import { attachGateway } from '../../src/socket/gateway.js';
import { createAuthenticator, type Authenticator } from '../../src/auth/session.js';
import { createSocketAuth } from '../../src/auth/socket.js';
import { makeMember, TEST_SECRET } from '../helpers/accounts.js';

let pool: Pool;
let url: string;
let gateway: ReturnType<typeof attachGateway>;
let authenticator: Authenticator;
let orgA: string;
let orgB: string;
let meetingA: string;
const httpServer = createHttpServer();
const open: Socket[] = [];

beforeAll(async () => {
  pool = createPool();
  await runMigrations(pool);
  orgA = await createOrg(pool, 'socket-acc-a');
  orgB = await createOrg(pool, 'socket-acc-b');
  meetingA = await createMeeting(pool, { orgId: orgA, title: 'Socket accounts', severity: 'SEV-3' });
  authenticator = createAuthenticator({ secret: TEST_SECRET, pool, allowLinks: false });
  gateway = attachGateway(httpServer, {
    pool,
    onSetState: async () => undefined,
    snapshot: async () => ({ state: null, entities: [], matches: null, notes: null, meetingType: null, contradictions: [] }),
    ...createSocketAuth(pool, authenticator),
  });
  await new Promise<void>((r) => httpServer.listen(0, r));
  url = `http://localhost:${(httpServer.address() as AddressInfo).port}`;
});

afterAll(async () => {
  for (const s of open) s.close();
  await gateway.close();
  httpServer.close();
  await pool.end();
});

function connect(token: string | null): Socket {
  const s = ioClient(url, { transports: ['websocket'], forceNew: true, reconnection: false, ...(token ? { auth: { token } } : {}) });
  open.push(s);
  return s;
}

function once<T>(socket: Socket, ev: string): Promise<T> {
  return new Promise((resolve) => socket.once(ev, resolve));
}

describe('the socket handshake', () => {
  it('refuses a connection with no token', async () => {
    const err = await once<Error>(connect(null), 'connect_error');
    expect(err.message).toBe('unauthorized');
  });

  it('refuses a forged token', async () => {
    const err = await once<Error>(connect('not.a.token'), 'connect_error');
    expect(err.message).toBe('unauthorized');
  });

  it('keeps another team’s Owner out of the meeting', async () => {
    const outsider = await makeMember(pool, orgB, 'owner');
    const s = connect(outsider.token);
    await once(s, 'connect');
    s.emit('meeting:subscribe', { meetingId: meetingA });
    expect((await once<{ error: string }>(s, 'meeting:error')).error).toBe('forbidden');
  });

  it('lets a member of the team in', async () => {
    const m = await makeMember(pool, orgA, 'viewer');
    const s = connect(m.token);
    await once(s, 'connect');
    s.emit('meeting:subscribe', { meetingId: meetingA });
    expect(await once<{ meetingId: string }>(s, 'meeting:subscribed')).toEqual({ meetingId: meetingA });
  });
});

describe('state changes', () => {
  it('refuses a Viewer’s and accepts a Member’s', async () => {
    const viewer = await makeMember(pool, orgA, 'viewer');
    const v = connect(viewer.token);
    await once(v, 'connect');
    v.emit('meeting:setState', { meetingId: meetingA, state: 'INVESTIGATING', actor: null });
    expect((await once<{ error: string }>(v, 'meeting:error')).error).toBe('forbidden_role');

    const member = await makeMember(pool, orgA, 'member');
    const m = connect(member.token);
    await once(m, 'connect');
    m.emit('meeting:setState', { meetingId: meetingA, state: 'INVESTIGATING', actor: null });
    expect(await once<{ meetingId: string }>(m, 'meeting:state:ack')).toEqual({ meetingId: meetingA });
  });
});

describe('removal', () => {
  it('closes the removed person’s sockets for that team', async () => {
    const m = await makeMember(pool, orgA, 'member');
    const s = connect(m.token);
    await once(s, 'connect');
    const gone = once<string>(s, 'disconnect');
    gateway.disconnectUser(m.userId, orgA);
    expect(await gone).toBe('io server disconnect');
  });

  it('refuses a new handshake once the membership is gone', async () => {
    const m = await makeMember(pool, orgA, 'member');
    await pool.query('delete from memberships where user_id = $1', [m.userId]);
    authenticator.invalidateUser(m.userId);
    expect((await once<Error>(connect(m.token), 'connect_error')).message).toBe('unauthorized');
  });
});
```

- [ ] **Step 2: Run it to see it fail**

Run: `pnpm vitest run apps/api/test/socket/accounts-socket.test.ts`
Expected: FAIL — `Failed to load url ../../src/auth/socket.js`.

- [ ] **Step 3: Implement**

`apps/api/src/auth/socket.ts`:

```ts
import type { Pool } from 'pg';
import { getMeeting } from '../db/meetings.js';
import type { Principal } from './roles.js';
import type { Authenticator } from './session.js';

export interface SocketAuth {
  /** The handshake: the same check the HTTP middleware runs. */
  authenticate(token: string | null): Promise<Principal | null>;
  /** Per meeting: only the meeting's own team may join its room. */
  authorise(meetingId: string, token: string | null): Promise<boolean>;
}

export function createSocketAuth(pool: Pool, authenticator: Authenticator): SocketAuth {
  const authenticate = async (token: string | null): Promise<Principal | null> => {
    if (token === null) return null;
    const result = await authenticator.authenticate(token);
    return result.ok ? result.principal : null;
  };
  return {
    authenticate,
    async authorise(meetingId, token) {
      const principal = await authenticate(token);
      if (principal === null) return false;
      const meeting = await getMeeting(pool, meetingId);
      return meeting !== null && meeting.orgId === principal.orgId;
    },
  };
}
```

In `apps/api/src/socket/gateway.ts`:

1. Add imports after line 21 (`import { readSegmentsAfter } from '../db/segments.js';`):

```ts
import { roleAtLeast, type Principal } from '../auth/roles.js';
```

2. Add to `GatewayDeps` (before its closing brace, line 60):

```ts
  /**
   * The handshake check. A refused handshake never connects, so a removed or signed-out
   * person cannot even open the socket. Absent means development: everyone connects.
   */
  authenticate?: (token: string | null) => Promise<Principal | null>;
```

3. Add to `Gateway` (before its closing brace, line 71):

```ts
  /** Closes every socket this person holds for this team (spec: removal disconnects). */
  disconnectUser(userId: string, orgId: string): void;
```

4. In `attachGateway`, after the `new Server(…)` call (line 82) add:

```ts
  const userRoom = (userId: string, orgId: string): string => `user:${userId}:${orgId}`;

  io.use((socket, next) => {
    if (deps.authenticate === undefined) {
      next();
      return;
    }
    const token = typeof socket.handshake.auth?.token === 'string' ? socket.handshake.auth.token : null;
    deps.authenticate(token).then(
      (principal) => {
        if (principal === null) {
          next(new Error('unauthorized'));
          return;
        }
        socket.data.principal = principal;
        next();
      },
      () => next(new Error('unauthorized')),
    );
  });
```

5. At the top of the `io.on('connection', (socket) => {` body, after the `const token = …` lines (line 88), add:

```ts
    const principal = socket.data.principal as Principal | undefined;
    if (principal?.userId) void socket.join(userRoom(principal.userId, principal.orgId));
```

6. In the `meeting:setState` handler, directly after the `if (!(await permitted(parsed.data.meetingId))) { … return; }` block (line 128), add:

```ts
        // Re-read, not taken from the handshake: a demotion reaches an open socket too.
        if (deps.authenticate !== undefined) {
          const fresh = await deps.authenticate(token).catch(() => null);
          if (fresh === null) {
            socket.emit('meeting:error', { error: 'forbidden' });
            return;
          }
          if (!roleAtLeast(fresh.role, 'member')) {
            socket.emit('meeting:error', { error: 'forbidden_role' });
            return;
          }
        }
```

7. In the returned object (lines 197-207) add after `broadcast(event) { … },`:

```ts
    disconnectUser(userId, orgId) {
      io.in(userRoom(userId, orgId)).disconnectSockets(true);
    },
```

In `apps/api/src/index.ts`:

1. Replace line 16 (`import { verifyJwt } from './auth/jwt.js';` — its only use, line 526, goes away below) with:

```ts
import { createAuthenticator } from './auth/session.js';
import { createSocketAuth } from './auth/socket.js';
```

2. Directly before line 461 (`const httpServer = createHttpServer(`) add:

```ts
const authSecret = process.env.AUTH_JWT_SECRET;
const allowLinks = process.env.AUTH_ALLOW_LINKS === 'on';
// One authenticator for both doors, so removing someone clears the cache the socket reads too.
const authenticator =
  authSecret === undefined || authSecret === '' ? null : createAuthenticator({ secret: authSecret, pool, allowLinks });
```

3. In the `createServer({ … })` call, after `pool,` (line 463) add:

```ts
    ...(authenticator ? { authenticator } : {}),
    allowLinks,
    // gateway is assigned below, before the server accepts its first request.
    onMemberRemoved: (userId, orgId) => gateway.disconnectUser(userId, orgId),
```

4. Replace lines 509-515 (`const authSecret = process.env.AUTH_JWT_SECRET;` and the `auth configured` log) with:

```ts
console.log(
  JSON.stringify({
    msg: 'auth configured',
    mode: authenticator === null ? 'open (development)' : 'accounts',
    legacyLinks: allowLinks ? 'on' : 'off',
  }),
);
```

5. Replace the `authorise: async (meetingId, token) => { … },` block in `attachGateway(httpServer, { … })` (lines 520-529, including the two comment lines above it) with:

```ts
  // The socket runs the same check as the HTTP middleware, from the same cache.
  // Without a secret every client is permitted, which is the development posture.
  ...(authenticator ? createSocketAuth(pool, authenticator) : {}),
```

- [ ] **Step 4: Run the tests to see them pass**

Run: `pnpm vitest run apps/api/test/socket; pnpm --filter @clausetrace/api typecheck`
Expected: PASS — `accounts-socket.test.ts` 7 tests, existing `gateway.test.ts` unchanged and green; typecheck exits 0.

- [ ] **Step 5: Commit**

```bash
git add apps/api/src/auth/socket.ts apps/api/src/socket/gateway.ts apps/api/src/index.ts apps/api/test/socket/accounts-socket.test.ts
git commit -m "feat(api): the socket handshake runs the account check, Viewers cannot move state, removal closes sockets" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

## Task 8: Root Owner script and deploy docs

**Files:**
- Create: `apps/api/src/accounts/create-owner.ts`, `scripts/create-owner.mjs`
- Modify: `docs/deploy.md` — smoke test (lines 47-61), "Day to day" table (lines 63-76), "How the login works" (lines 85-95)
- Test: `apps/api/test/accounts/create-owner.test.ts`

**Interfaces:**
- Consumes: `createOrg` (`db/meetings.ts`); `createPasswordLink`, `createUser`, `findUserByEmail`, `getOrgName`, `makeOwner`, `findPasswordLink`, `getMember` (Task 2); `accountLink` (Task 1); built output `apps/api/dist/accounts/create-owner.js`, `apps/api/dist/db/pool.js`, `apps/api/dist/db/migrate.js`.
- Produces:
  - `interface CreateOwnerInput { email: string; teamName: string; orgId?: string; baseUrl: string }`
  - `interface CreateOwnerResult { orgId: string; teamName: string; userId: string; link: string; expiresAt: string; createdOrg: boolean; createdUser: boolean }`
  - `createOwner(pool: Pool, input: CreateOwnerInput): Promise<CreateOwnerResult>`
  - CLI: `node scripts/create-owner.mjs <email> "<team name>" [--org <existing org id>]` printing `Team:`, `Owner:`, `Expires:`, `Link:` lines

- [ ] **Step 1: Write the failing test**

`apps/api/test/accounts/create-owner.test.ts`:

```ts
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
const tokenOf = (link: string): string => link.slice(`${BASE}/#reset=`.length);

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
    expect(r.link.startsWith(`${BASE}/#reset=`)).toBe(true);
    expect((await getMember(pool, r.orgId, r.userId))?.role).toBe('owner');
    expect(await findPasswordLink(pool, tokenOf(r.link))).toMatchObject({ userId: r.userId, orgId: r.orgId, email });
    const hours = (Date.parse(r.expiresAt) - Date.now()) / 3_600_000;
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

  it('reuses an existing account for the same email', async () => {
    const email = `owner-${randomUUID()}@test.local`;
    const first = await createOwner(pool, { email, teamName: 'Team One', baseUrl: BASE });
    const second = await createOwner(pool, { email: email.toUpperCase(), teamName: 'Team Two', baseUrl: BASE });
    expect(second).toMatchObject({ userId: first.userId, createdUser: false, createdOrg: true });
  });

  it('refuses an unknown team id and a bad email', async () => {
    await expect(createOwner(pool, { email: 'a@b.co', teamName: '', orgId: randomUUID(), baseUrl: BASE })).rejects.toThrow(/no team with id/);
    await expect(createOwner(pool, { email: 'not-an-email', teamName: 'T', baseUrl: BASE })).rejects.toThrow(/not an email address/);
  });
});
```

(`createMeeting` inserts into the `meetings` table, see `db/meetings.ts:52`.)

- [ ] **Step 2: Run it to see it fail**

Run: `pnpm vitest run apps/api/test/accounts/create-owner.test.ts`
Expected: FAIL — `Failed to load url ../../src/accounts/create-owner.js`.

- [ ] **Step 3: Implement**

`apps/api/src/accounts/create-owner.ts`:

```ts
import type { Pool } from 'pg';
import { accountLink } from '../auth/tokens.js';
import { createOrg } from '../db/meetings.js';
import { createPasswordLink, createUser, findUserByEmail, getOrgName, makeOwner } from '../db/accounts.js';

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
  link: string;
  expiresAt: string;
  createdOrg: boolean;
  createdUser: boolean;
}

/** The root Owner (spec §1 Root owner): no password yet, a one-time 24 h link to set one. */
export async function createOwner(pool: Pool, input: CreateOwnerInput): Promise<CreateOwnerResult> {
  const email = input.email.trim();
  if (!EMAIL.test(email)) throw new Error(`not an email address: ${email}`);

  let orgId: string;
  let teamName: string;
  let createdOrg = false;
  if (input.orgId !== undefined) {
    if (!UUID.test(input.orgId)) throw new Error(`not a team id: ${input.orgId}`);
    const existing = await getOrgName(pool, input.orgId);
    if (existing === null) throw new Error(`no team with id ${input.orgId}`);
    orgId = input.orgId;
    teamName = existing;
  } else {
    teamName = input.teamName.trim();
    if (teamName === '') throw new Error('a team name is required');
    orgId = await createOrg(pool, teamName);
    createdOrg = true;
  }

  const found = await findUserByEmail(pool, email);
  const user = found ?? (await createUser(pool, { email, name: '', passwordHash: null }));
  await makeOwner(pool, user.id, orgId);
  const { token, expiresAt } = await createPasswordLink(pool, { userId: user.id, orgId, createdBy: null });
  return {
    orgId,
    teamName,
    userId: user.id,
    link: accountLink(input.baseUrl, 'reset', token),
    expiresAt,
    createdOrg,
    createdUser: found === null,
  };
}
```

`scripts/create-owner.mjs`:

```js
// Makes someone the Owner of a team and prints a one-time link (24 h) to set their password.
//
//   node scripts/create-owner.mjs <email> "<team name>" [--org <existing org id>]
//
// With --org the existing team keeps all its meetings, documents and memory, and its
// name (rename it in the app, on the Team page). On the server:
//
//   cd /opt/clausetrace/deploy
//   sudo docker compose run --rm -T api node scripts/create-owner.mjs you@company.com "Team" --org <id>
//
// Imports the BUILT api: pnpm -r --filter "./packages/*" --filter "./apps/*" build.
// Needs WEB_URL, PUBLIC_URL or DOMAIN (the api container has PUBLIC_URL).
import { createPool } from '../apps/api/dist/db/pool.js';
import { runMigrations } from '../apps/api/dist/db/migrate.js';
import { createOwner } from '../apps/api/dist/accounts/create-owner.js';

const args = process.argv.slice(2);
const orgFlag = args.indexOf('--org');
const orgId = orgFlag === -1 ? undefined : args[orgFlag + 1];
const positional = orgFlag === -1 ? args : args.filter((_, i) => i !== orgFlag && i !== orgFlag + 1);
const [email, teamName = ''] = positional;
const base =
  process.env.WEB_URL ?? process.env.PUBLIC_URL ?? (process.env.DOMAIN ? `https://${process.env.DOMAIN}` : '');

if (!email || (orgFlag !== -1 && !orgId) || (orgId === undefined && !teamName.trim())) {
  console.error('usage: node scripts/create-owner.mjs <email> "<team name>" [--org <existing org id>]');
  process.exit(1);
}
if (!base) {
  console.error('WEB_URL, PUBLIC_URL or DOMAIN is not set: run this inside the api container');
  process.exit(1);
}

const pool = createPool();
try {
  await runMigrations(pool);
  const r = await createOwner(pool, { email, teamName, ...(orgId ? { orgId } : {}), baseUrl: base });
  console.log(`Team:    ${r.teamName} (${r.orgId})${r.createdOrg ? ' [new]' : ''}`);
  console.log(`Owner:   ${email}${r.createdUser ? ' [new account]' : ''}`);
  console.log(`Expires: ${r.expiresAt}`);
  console.log(`Link:    ${r.link}`);
  console.log('Send the link to the owner yourself. It works once.');
} catch (err) {
  console.error(err instanceof Error ? err.message : String(err));
  process.exitCode = 1;
} finally {
  await pool.end();
}
```

`docs/deploy.md` edits:

1. Replace the last smoke-test item (lines 57-58, `- [ ] Open the link in a private window after deleting the \`#t=…\` part → "This link has expired". (No link, no access.)`) with:

```markdown
- [ ] Open the site in a private window → the sign-in page. (No account, no access.)
- [ ] Sign in as the Owner → Team → invite yourself at another address as Viewer, open
      the link in a private window, join → "End meeting" and "Send ClauseTrace" are
      greyed out with "Your role (Viewer) can't do this".
```

2. In the "Day to day" table replace the row `| Update to the latest code | \`git pull && docker compose up -d --build\` |` with these rows:

```markdown
| Back up the database now | `docker compose exec -T postgres pg_dump -U postgres clausetrace \| gzip > /var/backups/clausetrace/manual-$(date +%F-%H%M).sql.gz` |
| Update to the latest code | **Back up first (row above)**, then `git pull && docker compose up -d --build` |
| Make someone a team's Owner (prints a 24 h set-password link) | `docker compose run --rm -T api node scripts/create-owner.mjs you@company.com "Team name"` |
```

3. Replace the whole "## How the login works" section (lines 85-95) with:

```markdown
## How the login works

Everyone has an account: an email and a password (at least 10 characters).

- The Owner is made once with `scripts/create-owner.mjs`, which prints a one-time link
  to set a password. It works for 24 hours.
- Owners and Admins invite people from the **Team** page: choose a role, copy the link,
  send it yourself (there are no invite emails). An invite link works once, for 7 days.
- Roles: **Owner** (everything, including making Owners and renaming the team),
  **Admin** (invites, roles, removals and reset links, but cannot change an Owner),
  **Member** (adds the bot to calls, ends meetings, edits notes, files GitHub issues,
  uploads documents), **Viewer** (reads everything, changes nothing).
- Forgotten password: an Admin presses **Reset link** on the Team page and sends the link.
- Removing someone signs them out on their next click and closes their live view.
- A team always keeps at least one Owner.

The old `#t=` dashboard links work only while `AUTH_ALLOW_LINKS=on` is in `.env`. Leave
it unset (off) once everyone has an account. `/clausetrace dashboard` in Discord now
links to the sign-in page.

## Moving an existing team to accounts (once)

From `/opt/clausetrace/deploy`:

1. Back up: `docker compose exec -T postgres pg_dump -U postgres clausetrace | gzip > /var/backups/clausetrace/before-accounts.sql.gz`
2. Add `AUTH_ALLOW_LINKS=on` to `.env`, so the links people already have keep working
   during the move.
3. Deploy: `git pull && docker compose up -d --build`
4. Find the team's id: `docker compose exec -T postgres psql -U postgres clausetrace -c "select id, name, created_at from orgs order by created_at"`
   (the Discord bot's team is `discord-team`).
5. Make the Owner, keeping every meeting, document and memory:
   `docker compose run --rm -T api node scripts/create-owner.mjs you@company.com "Team name" --org <id>`
6. Open the printed link, set the password, then invite the team from the Team page.
7. Once everyone has signed in, remove `AUTH_ALLOW_LINKS=on` from `.env` and run
   `docker compose up -d`.
```

- [ ] **Step 4: Run the test, build, and run the script once against the local database**

Run: `pnpm vitest run apps/api/test/accounts/create-owner.test.ts`
Expected: PASS — 4 tests.

Run (PowerShell): `pnpm -r --filter "./packages/*" --filter "./apps/*" build; $env:PUBLIC_URL='http://localhost:5173'; node scripts/create-owner.mjs script-check@test.local "Script Check Team"`
Expected: four lines starting `Team:    Script Check Team (` … ` [new]`, `Owner:   script-check@test.local [new account]`, `Expires: `, `Link:    http://localhost:5173/#reset=`; exit code 0. Running `node scripts/create-owner.mjs` with no arguments prints the usage line and exits 1.

- [ ] **Step 5: Commit**

```bash
git add apps/api/src/accounts/create-owner.ts scripts/create-owner.mjs apps/api/test/accounts/create-owner.test.ts docs/deploy.md
git commit -m "feat(api): create-owner.mjs makes a team's root Owner; deploy.md backs up before every update" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

## Task 9: Web session, sign-in and accept-invite pages (replacing link capture as the login)

**Files:**
- Modify: `apps/web/src/auth.ts` (add after `authToken`, line 37), `apps/web/src/nav.ts` (lines 4-48, 55-67), `apps/web/src/App.tsx` (lines 1-33, 61-71, 250-265), `apps/web/src/main.tsx` (lines 6-10), `apps/web/src/socket/client.ts` (lines 82-98)
- Create: `apps/web/src/accountsApi.ts`, `apps/web/src/session.ts`, `apps/web/src/views/AuthCard.tsx`, `apps/web/src/views/SignIn.tsx`, `apps/web/src/views/AcceptInvite.tsx`, `apps/web/test/stubApi.ts`
- Test: `apps/web/test/session.test.ts`, `apps/web/test/SignIn.test.tsx`, `apps/web/test/AcceptInvite.test.tsx`; modify `apps/web/test/nav.test.ts`, `apps/web/test/App.test.tsx` (lines 1-4, 14-15, 91-102)

**Interfaces:**
- Consumes: api endpoints from Tasks 5-6 (`/api/auth/status`, `/api/auth/login`, `/api/auth/me`, `/api/invites/:token`, `/api/invites/:token/accept`, `/api/password-links/:token`, `/api/me`, `/api/me/password`, `/api/invites`, `/api/members`, `/api/members/:userId`, `/api/members/:userId/reset-link`, `/api/team`); `apiFetch`, `authToken`, `UNAUTHORISED`, `announceUnauthorised` (`auth.ts`).
- Produces:
  - `auth.ts`: `setToken(next: string | null): void`, `tokenKind(): 'user' | 'link' | null`
  - `accountsApi.ts`: types `Role`, `InvitableRole`, `SessionUser`, `SessionTeam`, `Me`, `SignInResult`, `InviteInfo`, `PasswordLinkInfo`, `PendingInvite`, `TeamMember`; `splitAliases(text: string): string[]`; `fetchAuthStatus(apiUrl): Promise<{ accounts: boolean }>`, `signIn(apiUrl, email, password): Promise<SignInResult>`, `fetchMe(apiUrl): Promise<Me | null>`, `fetchInvite(apiUrl, token): Promise<InviteInfo>`, `acceptInvite(apiUrl, token, { name, password }): Promise<SignInResult>`, `fetchPasswordLink(apiUrl, token): Promise<PasswordLinkInfo>`, `setPasswordFromLink(apiUrl, token, { password, name? }): Promise<SignInResult>`, `updateProfile(apiUrl, { name?, aliases? }): Promise<Me>`, `changePassword(apiUrl, current, next): Promise<{ token: string }>`, `createInvite(apiUrl, { email, role }): Promise<{ id: string; link: string; expiresAt: string }>`, `listInvites(apiUrl): Promise<PendingInvite[]>`, `cancelInvite(apiUrl, id): Promise<void>`, `listMembers(apiUrl): Promise<TeamMember[]>`, `updateMember(apiUrl, userId, { role?, aliases? }): Promise<TeamMember>`, `removeMember(apiUrl, userId): Promise<void>`, `createResetLink(apiUrl, userId): Promise<{ link: string; expiresAt: string }>`, `renameTeam(apiUrl, name): Promise<SessionTeam>`
  - `session.ts`: `type SessionStatus = 'open' | 'loading' | 'signedOut' | 'user' | 'link'`, `interface SessionState`, `useSession` (Zustand), `ROLE_LABEL`, `roleAtLeast(role: Role, min: Role): boolean`, `interface Permission { allowed: boolean; reason: string }`, `permission(status, role, min): Permission`, `useCan(min: Role): Permission`, `initSession(apiUrl): Promise<void>`, `applySignIn(r: SignInResult): void`, `applyMe(me: Me): void`, `signOut(notice?: string | null): void`, `loadMembers(): Promise<void>`, `addAlias(userId: string, alias: string): Promise<void>`
  - `nav.ts`: `Route` gains `{ view: 'signin' }`, `{ view: 'invite'; token }`, `{ view: 'setPassword'; token }`, `{ view: 'team' }`, `{ view: 'profile' }`; `parseRoute(search: string, hash?: string): Route`
  - Views: `AuthCard({ title, children })` + class constants `authLabel`, `authField`, `authButton`, `authError`; `SignIn({ apiUrl })`; `AcceptInvite({ apiUrl, token, mode: 'invite' | 'reset' })`
  - Test helper `stubApi(routes: Record<string, Handler>)` keyed by `'METHOD /path'`, `json(body, status?)`

- [ ] **Step 1: Write the failing tests**

`apps/web/test/stubApi.ts`:

```ts
import { vi } from 'vitest';

export type Handler = (init: RequestInit | undefined) => Response | Promise<Response>;

export const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

/** Answers fetch by `METHOD /path`; anything unrouted is a 404, so a missed call shows up. */
export function stubApi(routes: Record<string, Handler>) {
  const spy = vi.fn(async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const href = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const handler = routes[`${init?.method ?? 'GET'} ${new URL(href).pathname}`];
    return handler ? handler(init) : json({ error: 'not_found' }, 404);
  });
  vi.stubGlobal('fetch', spy);
  return spy;
}
```

`apps/web/test/session.test.ts`:

```ts
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { authToken, setToken, tokenKind } from '../src/auth.js';
import type { Me } from '../src/accountsApi.js';
import { applySignIn, initSession, permission, signOut, useSession } from '../src/session.js';
import { json, stubApi } from './stubApi.js';

const API = 'http://api';
const fakeToken = (claims: object): string =>
  `h.${btoa(JSON.stringify(claims)).replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_')}.s`;
const ME: Me = {
  user: { id: 'u1', email: 'priya@acme.dev', name: 'Priya' },
  team: { id: 'o1', name: 'Acme' },
  role: 'admin',
  aliases: ['P'],
};

beforeEach(() => {
  localStorage.clear();
  setToken(null);
  useSession.setState({ status: 'open', apiUrl: '', notice: null, user: null, team: null, role: null, aliases: [], members: null });
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe('tokens', () => {
  it('tells an account session from a legacy link', () => {
    setToken(fakeToken({ org: 'o1', kind: 'user' }));
    expect(tokenKind()).toBe('user');
    setToken(fakeToken({ org: 'o1', sub: 'link', role: 'viewer' }));
    expect(tokenKind()).toBe('link');
    setToken(null);
    expect(tokenKind()).toBeNull();
    expect(localStorage.getItem('clausetrace.token')).toBeNull();
  });
});

describe('initSession', () => {
  it('loads the account behind a stored session token', async () => {
    setToken(fakeToken({ org: 'o1', kind: 'user' }));
    stubApi({ 'GET /api/auth/me': () => json(ME) });
    await initSession(API);
    expect(useSession.getState()).toMatchObject({ status: 'user', apiUrl: API, role: 'admin', team: { name: 'Acme' }, aliases: ['P'] });
  });

  it('signs out and forgets a token the api no longer accepts', async () => {
    setToken(fakeToken({ org: 'o1', kind: 'user' }));
    stubApi({ 'GET /api/auth/me': () => json({ error: 'unauthorized' }, 401) });
    await initSession(API);
    expect(useSession.getState().status).toBe('signedOut');
    expect(authToken()).toBeNull();
  });

  it('treats a legacy dashboard link as a link session', async () => {
    setToken(fakeToken({ org: 'o1', sub: 'link', role: 'viewer' }));
    await initSession(API);
    expect(useSession.getState().status).toBe('link');
  });

  it('asks for sign-in with no token when accounts are on, and stays open when they are off', async () => {
    stubApi({ 'GET /api/auth/status': () => json({ accounts: true }) });
    await initSession(API);
    expect(useSession.getState().status).toBe('signedOut');
    stubApi({ 'GET /api/auth/status': () => json({ accounts: false }) });
    await initSession(API);
    expect(useSession.getState().status).toBe('open');
  });
});

describe('applySignIn / signOut', () => {
  it('keeps the token on sign-in and drops it on sign-out, with the reason', () => {
    applySignIn({ ...ME, role: 'member', token: 't-1' });
    expect(authToken()).toBe('t-1');
    expect(useSession.getState()).toMatchObject({ status: 'user', role: 'member' });
    signOut('Your session has ended. Sign in again.');
    expect(authToken()).toBeNull();
    expect(useSession.getState()).toMatchObject({
      status: 'signedOut',
      user: null,
      role: null,
      notice: 'Your session has ended. Sign in again.',
    });
  });
});

describe('permission', () => {
  it('allows everything outside a signed-in account: the api still decides', () => {
    expect(permission('open', null, 'owner').allowed).toBe(true);
    expect(permission('loading', null, 'admin').allowed).toBe(true);
  });

  it('treats a legacy link as a Member', () => {
    expect(permission('link', null, 'member').allowed).toBe(true);
    expect(permission('link', null, 'admin')).toEqual({ allowed: false, reason: "Your role (Member) can't do this. Ask an Admin." });
  });

  it('follows the role matrix for an account', () => {
    expect(permission('user', 'viewer', 'member')).toEqual({ allowed: false, reason: "Your role (Viewer) can't do this. Ask an Admin." });
    expect(permission('user', 'admin', 'admin').allowed).toBe(true);
    expect(permission('user', 'admin', 'owner').allowed).toBe(false);
  });
});
```

`apps/web/test/SignIn.test.tsx`:

```tsx
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { SignIn } from '../src/views/SignIn.js';
import { useSession } from '../src/session.js';
import { authToken, setToken } from '../src/auth.js';
import { json, stubApi } from './stubApi.js';

const API = 'http://api';

beforeEach(() => {
  setToken(null);
  useSession.setState({ status: 'signedOut', apiUrl: API, notice: null });
  window.history.pushState({}, '', '/?view=signin');
});
afterEach(() => {
  vi.unstubAllGlobals();
});

function submit(email: string, password: string): void {
  fireEvent.change(screen.getByLabelText('Email'), { target: { value: email } });
  fireEvent.change(screen.getByLabelText('Password'), { target: { value: password } });
  fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
}

describe('SignIn', () => {
  it('says why the person was signed out', () => {
    useSession.setState({ notice: 'Your session has ended. Sign in again.' });
    render(<SignIn apiUrl={API} />);
    expect(screen.getByRole('heading', { name: 'Sign in to ClauseTrace' })).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('Your session has ended. Sign in again.');
  });

  it('shows the api’s one generic message when sign-in fails', async () => {
    stubApi({
      'POST /api/auth/login': () =>
        json({ error: 'invalid_credentials', message: 'That email and password do not match an account.' }, 401),
    });
    render(<SignIn apiUrl={API} />);
    submit('priya@acme.dev', 'wrong-password');
    expect(await screen.findByRole('alert')).toHaveTextContent('That email and password do not match an account.');
    expect(useSession.getState().status).toBe('signedOut');
  });

  it('signs in, keeps the token and goes home', async () => {
    const spy = stubApi({
      'POST /api/auth/login': () =>
        json({ token: 't-9', user: { id: 'u1', email: 'priya@acme.dev', name: 'Priya' }, team: { id: 'o1', name: 'Acme' }, role: 'member', aliases: [] }),
    });
    render(<SignIn apiUrl={API} />);
    submit('priya@acme.dev', 'correct-horse-battery');
    await waitFor(() => expect(useSession.getState().status).toBe('user'));
    expect(authToken()).toBe('t-9');
    expect(window.location.search).toBe('');
    const body = JSON.parse((spy.mock.calls[0]![1] as RequestInit).body as string) as unknown;
    expect(body).toEqual({ email: 'priya@acme.dev', password: 'correct-horse-battery' });
  });
});
```

`apps/web/test/AcceptInvite.test.tsx`:

```tsx
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { AcceptInvite } from '../src/views/AcceptInvite.js';
import { useSession } from '../src/session.js';
import { authToken, setToken } from '../src/auth.js';
import { json, stubApi } from './stubApi.js';

const API = 'http://api';
const INVITE = { team: 'Acme', role: 'member', email: 'nia@acme.dev', expiresAt: '2026-12-09T00:00:00.000Z' };
const session = (role: string, token: string) => ({
  token,
  user: { id: 'u2', email: 'nia@acme.dev', name: 'Nia' },
  team: { id: 'o1', name: 'Acme' },
  role,
  aliases: [],
});

beforeEach(() => {
  setToken(null);
  useSession.setState({ status: 'signedOut', apiUrl: API, notice: null, role: null });
});
afterEach(() => {
  vi.unstubAllGlobals();
});

function fill(name: string, password: string, confirm: string, button: string): void {
  fireEvent.change(screen.getByLabelText('Your name'), { target: { value: name } });
  fireEvent.change(screen.getByLabelText('Password'), { target: { value: password } });
  fireEvent.change(screen.getByLabelText('Confirm password'), { target: { value: confirm } });
  fireEvent.click(screen.getByRole('button', { name: button }));
}

describe('AcceptInvite (invite)', () => {
  it('names the team and role, then joins and signs in', async () => {
    const spy = stubApi({
      'GET /api/invites/tok-1': () => json(INVITE),
      'POST /api/invites/tok-1/accept': () => json(session('member', 't-2')),
    });
    render(<AcceptInvite apiUrl={API} token="tok-1" mode="invite" />);
    expect(await screen.findByRole('heading', { name: 'Join Acme' })).toBeInTheDocument();
    expect(screen.getByText(/invited as Member/)).toHaveTextContent('nia@acme.dev');
    fill('Nia', 'correct-horse-battery', 'correct-horse-battery', 'Join team');
    await waitFor(() => expect(useSession.getState().status).toBe('user'));
    expect(authToken()).toBe('t-2');
    expect(JSON.parse((spy.mock.calls[1]![1] as RequestInit).body as string)).toEqual({ name: 'Nia', password: 'correct-horse-battery' });
  });

  it('says to ask the admin for a new link when the invite is gone', async () => {
    stubApi({ 'GET /api/invites/old': () => json({ error: 'invite_invalid', message: 'gone' }, 410) });
    render(<AcceptInvite apiUrl={API} token="old" mode="invite" />);
    expect(await screen.findByRole('heading', { name: 'This link no longer works' })).toBeInTheDocument();
    expect(screen.getByText(/ask your admin for a new link/i)).toBeInTheDocument();
  });

  it('checks length and match before sending anything', async () => {
    const spy = stubApi({ 'GET /api/invites/tok-1': () => json(INVITE) });
    render(<AcceptInvite apiUrl={API} token="tok-1" mode="invite" />);
    await screen.findByRole('heading', { name: 'Join Acme' });
    fill('Nia', 'short', 'short', 'Join team');
    expect(screen.getByRole('alert')).toHaveTextContent('Use at least 10 characters.');
    fill('Nia', 'correct-horse-battery', 'correct-horse-batterz', 'Join team');
    expect(screen.getByRole('alert')).toHaveTextContent("The passwords don't match.");
    expect(spy).toHaveBeenCalledTimes(1);
  });
});

describe('AcceptInvite (set password)', () => {
  it('sets the Owner’s first password from a one-time link', async () => {
    stubApi({
      'GET /api/password-links/r-1': () => json({ team: 'Acme', email: 'olive@acme.dev', name: '' }),
      'POST /api/password-links/r-1': () => json(session('owner', 't-3')),
    });
    render(<AcceptInvite apiUrl={API} token="r-1" mode="reset" />);
    expect(await screen.findByRole('heading', { name: 'Set your password for Acme' })).toBeInTheDocument();
    fill('Olive', 'correct-horse-battery', 'correct-horse-battery', 'Set password');
    await waitFor(() => expect(useSession.getState().role).toBe('owner'));
    expect(authToken()).toBe('t-3');
  });
});
```

Append to `apps/web/test/nav.test.ts`:

```ts
describe('account routes', () => {
  it('reads invite and reset tokens from the fragment, and account views from the query', () => {
    expect(parseRoute('', '#invite=abc')).toEqual({ view: 'invite', token: 'abc' });
    expect(parseRoute('?meeting=m-1', '#reset=xyz')).toEqual({ view: 'setPassword', token: 'xyz' });
    expect(parseRoute('?view=signin')).toEqual({ view: 'signin' });
    expect(parseRoute('?view=team')).toEqual({ view: 'team' });
    expect(parseRoute('?view=profile')).toEqual({ view: 'profile' });
  });

  it('links to them', () => {
    expect(hrefFor({ view: 'team' })).toBe('/?view=team');
    expect(hrefFor({ view: 'profile' })).toBe('/?view=profile');
    expect(hrefFor({ view: 'signin' })).toBe('/?view=signin');
  });
});
```

In `apps/web/test/App.test.tsx`: add `import { useSession } from '../src/session.js';` after line 3; add `useSession.setState({ status: 'open', notice: null });` as the first line of the `beforeEach` (line 15); and replace the whole `describe('an expired link', …)` block (lines 91-102) with:

```tsx
describe('a refused token', () => {
  it('signs out and offers the sign-in page with the reason', async () => {
    const { UNAUTHORISED } = await import('../src/auth.js');
    const { act } = await import('@testing-library/react');
    render(<App />);
    act(() => {
      window.dispatchEvent(new Event(UNAUTHORISED));
    });
    expect(screen.getByRole('heading', { name: /sign in to clausetrace/i })).toBeInTheDocument();
    expect(screen.getByText('Your session has ended. Sign in again.')).toBeInTheDocument();
  });
});
```

- [ ] **Step 2: Run them to see them fail**

Run (PowerShell): `Set-Location E:\clausetrace-ai; pnpm vitest run apps/web/test/session.test.ts apps/web/test/SignIn.test.tsx apps/web/test/AcceptInvite.test.tsx apps/web/test/nav.test.ts apps/web/test/App.test.tsx`
Expected: FAIL — `Failed to resolve import "../src/session.js"`, `"../src/views/SignIn.js"`, `"../src/views/AcceptInvite.js"`; `nav.test.ts` account routes get `{ view: 'home' }`.

- [ ] **Step 3: Implement**

Add to `apps/web/src/auth.ts` after `authToken()` (line 37):

```ts
/** Keeps a session token across reloads; null signs out. */
export function setToken(next: string | null): void {
  token = next;
  try {
    if (next === null) localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, next);
  } catch {
    // A private window: signed in for this tab only.
  }
}

/** 'user' for an account's session, 'link' for a legacy dashboard link. Read, not trusted. */
export function tokenKind(): 'user' | 'link' | null {
  const payload = token?.split('.')[1];
  if (!payload) return null;
  try {
    const claims = JSON.parse(atob(payload.replace(/-/g, '+').replace(/_/g, '/'))) as { kind?: unknown };
    return claims.kind === 'user' ? 'user' : 'link';
  } catch {
    return null;
  }
}
```

and change its header comment (lines 1-6) to:

```ts
/**
 * The dashboard's session token: an account's, from signing in, or — while the api
 * still allows them — a legacy link's (`…/#t=<viewer token>`). A link token rides in
 * the fragment so no server logs it, and is wiped from the address bar so a screenshot
 * or a copied URL does not leak it. In development there is no token and the api asks
 * for none.
 */
```

`apps/web/src/accountsApi.ts`:

```ts
import { apiFetch, authToken } from './auth.js';

export type Role = 'owner' | 'admin' | 'member' | 'viewer';
export type InvitableRole = Exclude<Role, 'owner'>;

export interface SessionUser {
  id: string;
  email: string;
  name: string;
}
export interface SessionTeam {
  id: string;
  name: string;
}
export interface Me {
  user: SessionUser;
  team: SessionTeam;
  role: Role;
  aliases: string[];
}
export interface SignInResult extends Me {
  token: string;
}
export interface InviteInfo {
  team: string;
  role: InvitableRole;
  email: string;
  expiresAt: string;
}
export interface PasswordLinkInfo {
  team: string;
  email: string;
  name: string;
}
export interface PendingInvite {
  id: string;
  email: string;
  role: InvitableRole;
  invitedBy: string | null;
  createdAt: string;
  expiresAt: string;
}
export interface TeamMember {
  userId: string;
  orgId: string;
  email: string;
  name: string;
  role: Role;
  aliases: string[];
  joinedAt: string;
}

const JSON_HEADERS = { 'content-type': 'application/json' };

/** The api's own words when it gives them (a 403's reason, a 410's message). */
async function failure(res: Response): Promise<never> {
  const body = (await res.json().catch(() => ({}))) as { message?: string; reason?: string; error?: string };
  throw new Error(body.message ?? body.reason ?? body.error ?? `Request failed (${res.status})`);
}

async function read<T>(res: Response): Promise<T> {
  if (!res.ok) return failure(res);
  return (await res.json()) as T;
}

const post = (body: unknown, method = 'POST'): RequestInit => ({ method, headers: JSON_HEADERS, body: JSON.stringify(body) });

/** "Speaker 2, Devraj" → ["Speaker 2", "Devraj"]. */
export function splitAliases(text: string): string[] {
  return text
    .split(',')
    .map((a) => a.trim())
    .filter((a) => a !== '');
}

// Public endpoints use plain fetch: a 401 there is a wrong password, not an expired session.
export async function fetchAuthStatus(apiUrl: string): Promise<{ accounts: boolean }> {
  return read(await fetch(`${apiUrl}/api/auth/status`));
}

export async function signIn(apiUrl: string, email: string, password: string): Promise<SignInResult> {
  return read(await fetch(`${apiUrl}/api/auth/login`, post({ email, password })));
}

/** Null when the stored token is no longer accepted. */
export async function fetchMe(apiUrl: string): Promise<Me | null> {
  const token = authToken();
  const res = await fetch(`${apiUrl}/api/auth/me`, { headers: token ? { authorization: `Bearer ${token}` } : {} });
  if (res.status === 401) return null;
  return read(res);
}

export async function fetchInvite(apiUrl: string, token: string): Promise<InviteInfo> {
  return read(await fetch(`${apiUrl}/api/invites/${encodeURIComponent(token)}`));
}

export async function acceptInvite(apiUrl: string, token: string, input: { name: string; password: string }): Promise<SignInResult> {
  return read(await fetch(`${apiUrl}/api/invites/${encodeURIComponent(token)}/accept`, post(input)));
}

export async function fetchPasswordLink(apiUrl: string, token: string): Promise<PasswordLinkInfo> {
  return read(await fetch(`${apiUrl}/api/password-links/${encodeURIComponent(token)}`));
}

export async function setPasswordFromLink(
  apiUrl: string,
  token: string,
  input: { password: string; name?: string },
): Promise<SignInResult> {
  return read(await fetch(`${apiUrl}/api/password-links/${encodeURIComponent(token)}`, post(input)));
}

export async function updateProfile(apiUrl: string, patch: { name?: string; aliases?: string[] }): Promise<Me> {
  return read(await apiFetch(`${apiUrl}/api/me`, post(patch, 'PATCH')));
}

export async function changePassword(apiUrl: string, current: string, next: string): Promise<{ token: string }> {
  return read(await apiFetch(`${apiUrl}/api/me/password`, post({ current, next })));
}

export async function createInvite(
  apiUrl: string,
  input: { email: string; role: InvitableRole },
): Promise<{ id: string; link: string; expiresAt: string }> {
  return read(await apiFetch(`${apiUrl}/api/invites`, post(input)));
}

export async function listInvites(apiUrl: string): Promise<PendingInvite[]> {
  return read(await apiFetch(`${apiUrl}/api/invites`));
}

export async function cancelInvite(apiUrl: string, id: string): Promise<void> {
  const res = await apiFetch(`${apiUrl}/api/invites/${id}`, { method: 'DELETE' });
  if (!res.ok) await failure(res);
}

export async function listMembers(apiUrl: string): Promise<TeamMember[]> {
  return read(await apiFetch(`${apiUrl}/api/members`));
}

export async function updateMember(
  apiUrl: string,
  userId: string,
  patch: { role?: Role; aliases?: string[] },
): Promise<TeamMember> {
  return read(await apiFetch(`${apiUrl}/api/members/${userId}`, post(patch, 'PATCH')));
}

export async function removeMember(apiUrl: string, userId: string): Promise<void> {
  const res = await apiFetch(`${apiUrl}/api/members/${userId}`, { method: 'DELETE' });
  if (!res.ok) await failure(res);
}

export async function createResetLink(apiUrl: string, userId: string): Promise<{ link: string; expiresAt: string }> {
  return read(await apiFetch(`${apiUrl}/api/members/${userId}/reset-link`, { method: 'POST' }));
}

export async function renameTeam(apiUrl: string, name: string): Promise<SessionTeam> {
  return read(await apiFetch(`${apiUrl}/api/team`, post({ name }, 'PATCH')));
}
```

`apps/web/src/session.ts`:

```ts
import { create } from 'zustand';
import { setToken, tokenKind } from './auth.js';
import {
  fetchAuthStatus,
  fetchMe,
  listMembers,
  updateMember,
  type Me,
  type Role,
  type SessionTeam,
  type SessionUser,
  type SignInResult,
  type TeamMember,
} from './accountsApi.js';

export type { Role } from './accountsApi.js';

/**
 * open: no accounts (development) — the app behaves as before accounts.
 * loading: asking the api. signedOut: show sign-in. user: an account. link: a legacy link.
 */
export type SessionStatus = 'open' | 'loading' | 'signedOut' | 'user' | 'link';

export interface SessionState {
  status: SessionStatus;
  apiUrl: string;
  user: SessionUser | null;
  team: SessionTeam | null;
  role: Role | null;
  aliases: string[];
  /** Why the person is looking at the sign-in page, when it was not their choice. */
  notice: string | null;
  /** The team, loaded on demand (Team page, transcript speaker matching). */
  members: TeamMember[] | null;
}

const SIGNED_OUT = { user: null, team: null, role: null, aliases: [] as string[], members: null };

/** 'open' until initSession says otherwise: a page rendered without it (tests) behaves as before accounts. */
export const useSession = create<SessionState>(() => ({ status: 'open', apiUrl: '', notice: null, ...SIGNED_OUT }));

export const ROLE_LABEL: Record<Role, string> = { owner: 'Owner', admin: 'Admin', member: 'Member', viewer: 'Viewer' };
const RANK: Record<Role, number> = { viewer: 0, member: 1, admin: 2, owner: 3 };

export function roleAtLeast(role: Role, min: Role): boolean {
  return RANK[role] >= RANK[min];
}

export interface Permission {
  allowed: boolean;
  /** The tooltip on a disabled control. */
  reason: string;
}

/** The api enforces; this only hides what would be refused. A legacy link acts as a Member. */
export function permission(status: SessionStatus, role: Role | null, min: Role): Permission {
  const effective: Role | null = status === 'user' ? role : status === 'link' ? 'member' : null;
  if (effective === null || roleAtLeast(effective, min)) return { allowed: true, reason: '' };
  return { allowed: false, reason: `Your role (${ROLE_LABEL[effective]}) can't do this. Ask an Admin.` };
}

export function useCan(min: Role): Permission {
  const status = useSession((s) => s.status);
  const role = useSession((s) => s.role);
  return permission(status, role, min);
}

const fromMe = (me: Me) => ({ user: me.user, team: me.team, role: me.role, aliases: me.aliases });

/** Called once, before the first render, after captureToken(). */
export async function initSession(apiUrl: string): Promise<void> {
  useSession.setState({ apiUrl, status: 'loading' });
  const kind = tokenKind();
  if (kind === 'user') {
    let me: Me | null;
    try {
      me = await fetchMe(apiUrl);
    } catch {
      useSession.setState({ status: 'signedOut', notice: "ClauseTrace can't be reached right now. Try again in a moment." });
      return;
    }
    if (me === null) {
      setToken(null);
      useSession.setState({ status: 'signedOut', notice: null, ...SIGNED_OUT });
      return;
    }
    useSession.setState({ status: 'user', notice: null, ...fromMe(me) });
    return;
  }
  if (kind === 'link') {
    useSession.setState({ status: 'link' });
    return;
  }
  const { accounts } = await fetchAuthStatus(apiUrl).catch(() => ({ accounts: false }));
  useSession.setState({ status: accounts ? 'signedOut' : 'open' });
}

export function applySignIn(result: SignInResult): void {
  setToken(result.token);
  useSession.setState({ status: 'user', notice: null, members: null, ...fromMe(result) });
}

export function applyMe(me: Me): void {
  useSession.setState(fromMe(me));
}

export function signOut(notice: string | null = null): void {
  setToken(null);
  useSession.setState({ status: 'signedOut', notice, ...SIGNED_OUT });
}

export async function loadMembers(): Promise<void> {
  const { apiUrl } = useSession.getState();
  try {
    useSession.setState({ members: await listMembers(apiUrl) });
  } catch {
    useSession.setState({ members: [] });
  }
}

/** "This is <member>": the speaker's display name joins that member's aliases. */
export async function addAlias(userId: string, alias: string): Promise<void> {
  const { apiUrl, members, user } = useSession.getState();
  const member = members?.find((m) => m.userId === userId);
  if (member === undefined) throw new Error('That person is no longer in the team.');
  const updated = await updateMember(apiUrl, userId, { aliases: [...member.aliases, alias] });
  useSession.setState((s) => ({
    members: (s.members ?? []).map((m) => (m.userId === userId ? updated : m)),
    ...(user?.id === userId ? { aliases: updated.aliases } : {}),
  }));
}
```

In `apps/web/src/nav.ts`:
- In the header comment (lines 4-14) add the lines ` *   ?view=team       the team (Owner/Admin)`, ` *   ?view=profile    my profile`, ` *   ?view=signin     sign in`, ` *   #invite=<token>  accept an invite`, ` *   #reset=<token>   set a password from a one-time link`.
- Replace the `Route` type and `parseRoute` (lines 15-30) with:

```ts
export type Route =
  | { view: 'home' }
  | { view: 'meeting'; meetingId: string }
  | { view: 'graph' }
  | { view: 'documents' }
  | { view: 'insights' }
  | { view: 'team' }
  | { view: 'profile' }
  | { view: 'signin' }
  | { view: 'invite'; token: string }
  | { view: 'setPassword'; token: string };

const QUERY_VIEWS = ['documents', 'insights', 'team', 'profile', 'signin'] as const;
type QueryView = (typeof QUERY_VIEWS)[number];

/** Invite and reset tokens ride in the fragment, like the old link tokens: no server logs them. */
export function parseRoute(search: string, hash = ''): Route {
  const fragment = new URLSearchParams(hash.replace(/^#/, ''));
  const invite = fragment.get('invite');
  if (invite) return { view: 'invite', token: invite };
  const reset = fragment.get('reset');
  if (reset) return { view: 'setPassword', token: reset };

  const params = new URLSearchParams(search);
  const meetingId = params.get('meeting') ?? '';
  if (meetingId !== '') return { view: 'meeting', meetingId };
  if (params.get('graph') === '1') return { view: 'graph' };
  const view = params.get('view');
  if ((QUERY_VIEWS as readonly string[]).includes(view ?? '')) return { view: view as QueryView };
  return { view: 'home' };
}
```

- In `hrefFor`, add as its first two lines:

```ts
  if (route.view === 'invite') return `/#invite=${route.token}`;
  if (route.view === 'setPassword') return `/#reset=${route.token}`;
```

  and replace lines 39-40 (the `documents`/`insights` `next.set` lines) with:

```ts
  if ((QUERY_VIEWS as readonly string[]).includes(route.view)) next.set('view', route.view);
```

- In `useRoute` (lines 55-67) both `parseRoute(window.location.search)` calls become `parseRoute(window.location.search, window.location.hash)`, and add `window.addEventListener('hashchange', update);` / `window.removeEventListener('hashchange', update);` beside the `popstate` pair.

`apps/web/src/views/AuthCard.tsx`:

```tsx
import type { JSX, ReactNode } from 'react';
import { Sparkles } from 'lucide-react';

export const authLabel = 'flex flex-col gap-1 text-[13px] font-medium text-fg';
export const authField =
  'rounded-xl border border-edge bg-ink-sunken px-3 py-2 text-[14px] text-fg placeholder:text-fg-faint focus:border-signal-info focus:outline-none';
export const authButton =
  'mt-1 rounded-xl bg-signal-info px-4 py-2.5 text-sm font-medium text-ink hover:bg-signal-info/90 disabled:opacity-50';
export const authError = 'rounded-xl border border-signal-bad/40 bg-signal-bad/10 px-3 py-2 text-[13px] text-signal-badText';

/** The signed-out pages: one centred card, no sidebar (there is no team to show yet). */
export function AuthCard({ title, children }: { title: string; children: ReactNode }): JSX.Element {
  return (
    <div className="flex min-h-screen items-center justify-center bg-ink px-4 text-fg">
      <div className="w-full max-w-sm rounded-2xl border border-edge bg-ink-panel p-6 shadow-sm">
        <div className="mb-4 flex items-center gap-2 text-[15px] font-semibold text-fg-bright">
          <span className="flex size-7 items-center justify-center rounded-xl bg-gradient-to-br from-[#1A73E8] to-[#8B5CF6] text-white">
            <Sparkles className="size-4" aria-hidden="true" />
          </span>
          ClauseTrace
        </div>
        <h1 className="mb-2 text-[20px] font-semibold text-fg-bright">{title}</h1>
        {children}
      </div>
    </div>
  );
}
```

`apps/web/src/views/SignIn.tsx`:

```tsx
import { useState, type FormEvent, type JSX } from 'react';
import { signIn } from '../accountsApi.js';
import { navigate } from '../nav.js';
import { applySignIn, useSession } from '../session.js';
import { AuthCard, authButton, authError, authField, authLabel } from './AuthCard.js';

export function SignIn({ apiUrl }: { apiUrl: string }): JSX.Element {
  const notice = useSession((s) => s.notice);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = (e: FormEvent): void => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    void signIn(apiUrl, email.trim(), password)
      .then((result) => {
        applySignIn(result);
        navigate({ view: 'home' });
      })
      .catch((err: unknown) => setError(err instanceof Error ? err.message : String(err)))
      .finally(() => setBusy(false));
  };

  return (
    <AuthCard title="Sign in to ClauseTrace">
      {notice !== null && (
        <p role="status" className="mb-3 rounded-xl bg-ink-chip px-3 py-2 text-[13px] text-fg">
          {notice}
        </p>
      )}
      <form onSubmit={submit} className="flex flex-col gap-3">
        <label className={authLabel}>
          Email
          <input className={authField} type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
        </label>
        <label className={authLabel}>
          Password
          <input
            className={authField}
            type="password"
            autoComplete="current-password"
            required
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
        </label>
        {error !== null && (
          <p role="alert" className={authError}>
            {error}
          </p>
        )}
        <button type="submit" disabled={busy} className={authButton}>
          {busy ? 'Signing in…' : 'Sign in'}
        </button>
      </form>
      <p className="mt-4 text-[12px] text-fg-faint">No account yet? Ask your team&apos;s admin for an invite link.</p>
    </AuthCard>
  );
}
```

`apps/web/src/views/AcceptInvite.tsx`:

```tsx
import { useEffect, useState, type FormEvent, type JSX } from 'react';
import {
  acceptInvite,
  fetchInvite,
  fetchPasswordLink,
  setPasswordFromLink,
  type InviteInfo,
  type PasswordLinkInfo,
} from '../accountsApi.js';
import { navigate } from '../nav.js';
import { applySignIn, ROLE_LABEL } from '../session.js';
import { AuthCard, authButton, authError, authField, authLabel } from './AuthCard.js';

const MIN_PASSWORD = 10;

/** One page for both one-time links: joining a team, and setting a password (first or reset). */
export function AcceptInvite({ apiUrl, token, mode }: { apiUrl: string; token: string; mode: 'invite' | 'reset' }): JSX.Element {
  const [invite, setInvite] = useState<InviteInfo | null>(null);
  const [link, setLink] = useState<PasswordLinkInfo | null>(null);
  const [gone, setGone] = useState(false);
  const [name, setName] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let cancelled = false;
    const load =
      mode === 'invite'
        ? fetchInvite(apiUrl, token).then((i) => {
            if (!cancelled) setInvite(i);
          })
        : fetchPasswordLink(apiUrl, token).then((l) => {
            if (cancelled) return;
            setLink(l);
            setName(l.name);
          });
    load.catch(() => {
      if (!cancelled) setGone(true);
    });
    return () => {
      cancelled = true;
    };
  }, [apiUrl, token, mode]);

  if (gone) {
    return (
      <AuthCard title="This link no longer works">
        <p className="text-[14px] text-fg-mid">It has expired or was already used. Ask your admin for a new link.</p>
      </AuthCard>
    );
  }
  const team = invite?.team ?? link?.team;
  if (team === undefined) {
    return (
      <AuthCard title="Opening your link…">
        <p className="text-[14px] text-fg-mid">One moment.</p>
      </AuthCard>
    );
  }

  const submit = (e: FormEvent): void => {
    e.preventDefault();
    if (password.length < MIN_PASSWORD) {
      setError(`Use at least ${MIN_PASSWORD} characters.`);
      return;
    }
    if (password !== confirm) {
      setError("The passwords don't match.");
      return;
    }
    setError(null);
    setBusy(true);
    const trimmed = name.trim();
    const done =
      mode === 'invite'
        ? acceptInvite(apiUrl, token, { name: trimmed, password })
        : setPasswordFromLink(apiUrl, token, { password, ...(trimmed !== '' ? { name: trimmed } : {}) });
    void done
      .then((result) => {
        applySignIn(result);
        navigate({ view: 'home' });
      })
      .catch((err: unknown) => setError(err instanceof Error ? err.message : String(err)))
      .finally(() => setBusy(false));
  };

  return (
    <AuthCard title={mode === 'invite' ? `Join ${team}` : `Set your password for ${team}`}>
      <p className="mb-4 text-[14px] text-fg-mid">
        {invite !== null ? `You're invited as ${ROLE_LABEL[invite.role]} (${invite.email}).` : `For ${link?.email ?? ''}.`}
      </p>
      <form onSubmit={submit} className="flex flex-col gap-3">
        <label className={authLabel}>
          Your name
          <input
            className={authField}
            autoComplete="name"
            maxLength={100}
            required={mode === 'invite'}
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </label>
        <label className={authLabel}>
          Password
          <input className={authField} type="password" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} />
        </label>
        <label className={authLabel}>
          Confirm password
          <input className={authField} type="password" autoComplete="new-password" value={confirm} onChange={(e) => setConfirm(e.target.value)} />
        </label>
        {error !== null && (
          <p role="alert" className={authError}>
            {error}
          </p>
        )}
        <button type="submit" disabled={busy} className={authButton}>
          {busy ? 'One moment…' : mode === 'invite' ? 'Join team' : 'Set password'}
        </button>
      </form>
    </AuthCard>
  );
}
```

In `apps/web/src/App.tsx`:
1. Keep line 5 (`import { orgFromToken, UNAUTHORISED } from './auth.js';`) and add after line 13:

```tsx
import { signOut, useSession } from './session.js';
import { SignIn } from './views/SignIn.js';
import { AcceptInvite } from './views/AcceptInvite.js';
```

2. Replace `App` (lines 24-33) with:

```tsx
export function App(): JSX.Element {
  const status = useSession((s) => s.status);
  const route = useRoute();
  useEffect(() => {
    // A refused token: expired, revoked by a password change, or the person was removed.
    const onRefused = (): void => signOut('Your session has ended. Sign in again.');
    window.addEventListener(UNAUTHORISED, onRefused);
    return () => window.removeEventListener(UNAUTHORISED, onRefused);
  }, []);
  // One-time links open whatever the session: the person following one has none yet.
  if (route.view === 'invite') return <AcceptInvite apiUrl={API_URL} token={route.token} mode="invite" />;
  if (route.view === 'setPassword') return <AcceptInvite apiUrl={API_URL} token={route.token} mode="reset" />;
  if (status === 'loading') return <Loading />;
  if (status === 'signedOut') return <SignIn apiUrl={API_URL} />;
  return <Shell />;
}

function Loading(): JSX.Element {
  return (
    <div className="flex h-screen items-center justify-center bg-ink text-sm text-fg-mid" role="status">
      Opening ClauseTrace…
    </div>
  );
}
```

3. In `Shell`, after line 64 (`const meetingOrg = …`) add `const sessionTeam = useSession((s) => s.team?.id ?? null);` and change lines 70-71 to:

```tsx
  const orgId =
    params.get('org') ?? sessionTeam ?? orgFromToken() ?? import.meta.env.VITE_ORG_ID ?? meetingOrg ?? lastMeetingOrg ?? null;
```

4. Delete the `Expired` component (lines 250-265, from `/** The only login there is: a fresh link from the bot. */` to the end of the file).

In `apps/web/src/main.tsx`, add `import { initSession } from './session.js';` after line 6, and after `captureToken();` (line 11) add:

```tsx
// Before the first render: the page shows sign-in, the app, or a moment's wait.
void initSession(API_URL);
```

In `apps/web/src/socket/client.ts`, replace lines 82-85 and 95-97 (the `meeting:error` and `disconnect` handlers) with:

```ts
  // The api answers a token it will not accept with a forbidden error per meeting, and
  // refuses the handshake outright for a removed or signed-out person.
  socket.on('meeting:error', (e: { error?: string }) => {
    if (e?.error === 'forbidden') announceUnauthorised();
  });
  socket.on('connect_error', (err: Error) => {
    if (err.message === 'unauthorized') announceUnauthorised();
  });
```

```ts
  socket.on('disconnect', (reason: string) => {
    store.setConnection('offline');
    // The server closed it on purpose: the person was removed from the team.
    if (reason === 'io server disconnect') announceUnauthorised();
  });
```

- [ ] **Step 4: Run the tests to see them pass**

Run (PowerShell): `Set-Location E:\clausetrace-ai; pnpm vitest run apps/web/test/session.test.ts apps/web/test/SignIn.test.tsx apps/web/test/AcceptInvite.test.tsx apps/web/test/nav.test.ts apps/web/test/App.test.tsx apps/web/test/auth.test.ts; pnpm --filter @clausetrace/web typecheck`
Expected: PASS — session 9, SignIn 3, AcceptInvite 4, nav and App and auth all green; typecheck exits 0. (If typecheck says `has no exported member` for a `@clausetrace/*` type, rebuild the packages: `pnpm -r --filter "./packages/*" build`.)

- [ ] **Step 5: Commit**

```bash
git add apps/web/src/auth.ts apps/web/src/accountsApi.ts apps/web/src/session.ts apps/web/src/nav.ts apps/web/src/views/AuthCard.tsx apps/web/src/views/SignIn.tsx apps/web/src/views/AcceptInvite.tsx apps/web/src/App.tsx apps/web/src/main.tsx apps/web/src/socket/client.ts apps/web/test/stubApi.ts apps/web/test/session.test.ts apps/web/test/SignIn.test.tsx apps/web/test/AcceptInvite.test.tsx apps/web/test/nav.test.ts apps/web/test/App.test.tsx
git commit -m "feat(web): sign in, accept an invite or set a password; a refused session returns to sign-in" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

## Task 10: Role-aware controls (disabled with a tooltip, or hidden)

**Files:**
- Modify: `apps/web/src/panels/OpenItems.tsx:1-35`, `apps/web/src/components/JoinCall.tsx:1, 47, 97-104`, `apps/web/src/components/StateStepper.tsx:25-80`, `apps/web/src/panels/AgendaPanel.tsx:1, 25, 56-63, 82-88`, `apps/web/src/components/DocumentsPanel.tsx:3, 24, 99-113, 151-160`, `apps/web/src/components/MeetingHeader.tsx:19, 31, 248-251`, `apps/web/src/panels/NotesPanel.tsx:5, 22, 39-46`
- Test: `apps/web/test/role-controls.test.tsx`

**Interfaces:**
- Consumes: `useCan(min: Role): Permission` and `useSession` (Task 9).
- Produces: no new exports. Every Member-level control (mark done, send ClauseTrace, incident stepper, agenda add/remove, document upload/remove, End meeting, File all in GitHub) is disabled with `title={reason}` — or hidden, for the agenda's hover-only remove button — when the signed-in role is below Member. In `open`/`loading`/`link` sessions nothing changes, so every existing component test keeps passing.

- [ ] **Step 1: Write the failing test**

`apps/web/test/role-controls.test.tsx`:

```tsx
import { describe, it, expect, afterEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { useSession, type Role } from '../src/session.js';
import { OpenItems } from '../src/panels/OpenItems.js';
import { StateStepper } from '../src/components/StateStepper.js';
import { JoinCall } from '../src/components/JoinCall.js';
import { AgendaPanel } from '../src/panels/AgendaPanel.js';

const REASON = "Your role (Viewer) can't do this. Ask an Admin.";
const signedInAs = (role: Role): void => useSession.setState({ status: 'user', role });
const items = [
  { id: 'a1', text: 'Write the session store', owner: 'Dev', meetingId: 'm1', meetingTitle: 'Auth planning', createdAt: '2026-10-03T09:00:00.000Z' },
];

afterEach(() => {
  useSession.setState({ status: 'open', role: null });
});

describe('controls a Viewer cannot use', () => {
  it('disables marking an item done, and says why', () => {
    signedInAs('viewer');
    render(<OpenItems items={items} onDone={async () => {}} />);
    const button = screen.getByRole('button', { name: /mark done/i });
    expect(button).toBeDisabled();
    expect(button).toHaveAttribute('title', REASON);
  });

  it('disables sending the bot into a call, even with a good link', () => {
    signedInAs('viewer');
    render(<JoinCall start={async () => 'm1'} onStarted={() => {}} />);
    fireEvent.change(screen.getByLabelText(/meeting link/i), { target: { value: 'https://meet.google.com/abc-defg-hij' } });
    const send = screen.getByRole('button', { name: /send clausetrace/i });
    expect(send).toBeDisabled();
    expect(send).toHaveAttribute('title', REASON);
  });

  it('makes the incident stepper read-only', () => {
    signedInAs('viewer');
    render(<StateStepper current="DETECTED" onSelect={() => {}} />);
    expect(screen.queryAllByRole('button')).toHaveLength(0);
    expect(screen.getByLabelText('Incident state')).toHaveAttribute('title', REASON);
  });

  it('hides removing agenda items and disables adding them', () => {
    signedInAs('viewer');
    render(<AgendaPanel items={[{ text: 'Auth', status: 'pending', segmentIds: [] }]} onChange={async () => {}} onHighlight={() => {}} />);
    expect(screen.queryByRole('button', { name: 'Remove Auth' })).toBeNull();
    expect(screen.getByPlaceholderText('Add an item…')).toBeDisabled();
  });
});

describe('the same controls for a Member', () => {
  it('are enabled', () => {
    signedInAs('member');
    render(<OpenItems items={items} onDone={async () => {}} />);
    expect(screen.getByRole('button', { name: /mark done/i })).toBeEnabled();
    render(<AgendaPanel items={[{ text: 'Auth', status: 'pending', segmentIds: [] }]} onChange={async () => {}} onHighlight={() => {}} />);
    expect(screen.getByRole('button', { name: 'Remove Auth' })).toBeEnabled();
    render(<StateStepper current="DETECTED" onSelect={() => {}} />);
    expect(screen.getAllByRole('button', { name: /INVESTIGATING/ })).toHaveLength(1);
  });
});
```

- [ ] **Step 2: Run it to see it fail**

Run (PowerShell): `Set-Location E:\clausetrace-ai; pnpm vitest run apps/web/test/role-controls.test.tsx`
Expected: FAIL — `expected <button> to be disabled` for the Viewer cases; `Remove Auth` is found for the Viewer.

- [ ] **Step 3: Implement**

Each component imports the hook: `import { useCan } from '../session.js';` (add next to its other imports), and calls `const can = useCan('member');` as the first line of the component body.

`apps/web/src/panels/OpenItems.tsx` — the mark-done button (lines 28-35) becomes:

```tsx
            <button
              type="button"
              aria-label={`Mark done: ${i.text}`}
              title={can.allowed ? 'Mark done' : can.reason}
              disabled={!can.allowed}
              onClick={() => void onDone(i.id).then(() => setDone((s) => new Set(s).add(i.id)))}
              className="mt-0.5 flex-none text-fg-faint hover:text-signal-ok disabled:cursor-not-allowed disabled:opacity-40"
            >
```

`apps/web/src/components/JoinCall.tsx` — the submit button (lines 97-104) becomes:

```tsx
          <button
            type="submit"
            disabled={platform === null || busy || !can.allowed}
            title={can.allowed ? undefined : can.reason}
            className="flex items-center justify-center gap-2 rounded-xl bg-signal-info px-5 py-2.5 text-sm font-medium text-ink hover:bg-signal-info/90 disabled:opacity-40"
          >
```

`apps/web/src/components/StateStepper.tsx` — after `const can = useCan('member');` add `const select = can.allowed ? onSelect : undefined;`; the `<ol>` opening tag becomes:

```tsx
    <ol
      className="flex flex-col gap-1.5"
      aria-label="Incident state"
      title={onSelect !== undefined && !can.allowed ? can.reason : undefined}
    >
```

and inside the map `{onSelect ? (` becomes `{select ? (` and `onClick={() => onSelect(state)}` becomes `onClick={() => select(state)}`.

`apps/web/src/panels/AgendaPanel.tsx` — wrap the remove button (lines 56-63) as `{can.allowed && ( <button …>×</button> )}`, and the add input (lines 82-88) gains:

```tsx
          disabled={!can.allowed}
          title={can.allowed ? undefined : can.reason}
```

`apps/web/src/components/DocumentsPanel.tsx` — the upload `<label` (line 99) gains `title={can.allowed ? undefined : can.reason}` and its class condition `busy ? 'pointer-events-none opacity-60' : ''` becomes `busy || !can.allowed ? 'pointer-events-none opacity-60' : ''`; the file input's `disabled={busy}` (line 111) becomes `disabled={busy || !can.allowed}`; the remove button (lines 151-160) becomes:

```tsx
            <button
              type="button"
              aria-label={`Remove ${d.filename}`}
              title={can.allowed ? 'Remove the document and everything it taught ClauseTrace' : can.reason}
              disabled={!can.allowed}
              className="flex-none rounded-xl p-2 text-fg-mid hover:bg-ink-chip hover:text-signal-bad disabled:cursor-not-allowed disabled:opacity-40"
              onClick={() => void onRemove(d.id)}
            >
```

`apps/web/src/components/MeetingHeader.tsx` — the End meeting button's opening lines (248-250) become:

```tsx
            <button
              type="button"
              disabled={closing || meeting === null || !can.allowed}
              title={can.allowed ? undefined : can.reason}
```

`apps/web/src/panels/NotesPanel.tsx` — the File-all button (lines 39-46) becomes:

```tsx
          <button
            type="button"
            disabled={filingAll || !can.allowed}
            title={can.allowed ? undefined : can.reason}
            onClick={() => {
              setFilingAll(true);
              void fileAll().finally(() => setFilingAll(false));
            }}
            className="rounded-full border border-edge-btn bg-ink-panel px-3 py-1 text-[11px] font-medium text-signal-info hover:border-signal-info disabled:opacity-50"
          >
```

- [ ] **Step 4: Run the tests to see them pass**

Run (PowerShell): `Set-Location E:\clausetrace-ai; pnpm vitest run apps/web; pnpm --filter @clausetrace/web typecheck`
Expected: PASS — `role-controls.test.tsx` 5 tests; every existing web test still green (their session is `open`); typecheck exits 0.

- [ ] **Step 5: Commit**

```bash
git add apps/web/src/panels/OpenItems.tsx apps/web/src/components/JoinCall.tsx apps/web/src/components/StateStepper.tsx apps/web/src/panels/AgendaPanel.tsx apps/web/src/components/DocumentsPanel.tsx apps/web/src/components/MeetingHeader.tsx apps/web/src/panels/NotesPanel.tsx apps/web/test/role-controls.test.tsx
git commit -m "feat(web): controls a role cannot use are disabled with the reason, or hidden" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

## Task 11: Team page, My profile page, sidebar name and role

**Files:**
- Create: `apps/web/src/views/TeamView.tsx`, `apps/web/src/views/ProfileView.tsx`
- Modify: `apps/web/src/shell/Sidebar.tsx` (lines 1-18, 31-36, 54-56, 101, 170-193), `apps/web/src/App.tsx` (imports; `Shell` view switch lines 121-157; `MobileBar` lines 162-205)
- Test: `apps/web/test/TeamView.test.tsx`, `apps/web/test/ProfileView.test.tsx`, `apps/web/test/Sidebar.test.tsx`

**Interfaces:**
- Consumes: `listMembers`, `listInvites`, `createInvite`, `cancelInvite`, `updateMember`, `removeMember`, `createResetLink`, `renameTeam`, `updateProfile`, `changePassword`, `splitAliases`, types `Role`, `InvitableRole`, `TeamMember`, `PendingInvite` (Task 9 `accountsApi.ts`); `useSession`, `useCan`, `ROLE_LABEL`, `roleAtLeast`, `applyMe`, `signOut` (Task 9 `session.ts`); `setToken` (`auth.ts`); `linkProps`, `navigate`, `Route` (`nav.ts`); `initials` (`speakers.ts`).
- Produces: `TeamView({ apiUrl }: { apiUrl: string }): JSX.Element` (members with role select, aliases, reset link, remove; pending invites with copy-once/cancel; invite form; rename for Owners), `ProfileView({ apiUrl }: { apiUrl: string }): JSX.Element` (name, aliases, password, sign out); `?view=team` and `?view=profile` render them; the sidebar shows "name / Role · Team" linking to My profile and a "Team" entry for Owners/Admins.

- [ ] **Step 1: Write the failing tests**

`apps/web/test/TeamView.test.tsx`:

```tsx
import { describe, it, expect, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { TeamView } from '../src/views/TeamView.js';
import { useSession, type Role } from '../src/session.js';
import type { TeamMember } from '../src/accountsApi.js';
import { json, stubApi } from './stubApi.js';

const API = 'http://api';
const OWNER: TeamMember = { userId: 'u-owner', orgId: 'o1', email: 'olive@acme.dev', name: 'Olive', role: 'owner', aliases: [], joinedAt: '2026-12-01T00:00:00.000Z' };
const MEMBER: TeamMember = { userId: 'u-mem', orgId: 'o1', email: 'mo@acme.dev', name: 'Mo', role: 'member', aliases: ['Speaker 2'], joinedAt: '2026-12-02T00:00:00.000Z' };

function signedInAs(role: Role): void {
  useSession.setState({
    status: 'user',
    apiUrl: API,
    role,
    user: { id: role === 'owner' ? 'u-owner' : 'u-admin', email: 'x@acme.dev', name: 'X' },
    team: { id: 'o1', name: 'Acme' },
    members: null,
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
  useSession.setState({ status: 'open', role: null, team: null, user: null, members: null });
});

describe('TeamView', () => {
  it('is closed to Members and Viewers', () => {
    signedInAs('member');
    render(<TeamView apiUrl={API} />);
    expect(screen.getByText('Only Owners and Admins can manage the team.')).toBeInTheDocument();
  });

  it('lists members and creates an invite link that is shown once', async () => {
    let invites: unknown[] = [];
    const spy = stubApi({
      'GET /api/members': () => json([OWNER, MEMBER]),
      'GET /api/invites': () => json(invites),
      'POST /api/invites': () => {
        invites = [{ id: 'i1', email: 'nia@acme.dev', role: 'viewer', invitedBy: 'X', createdAt: '2026-12-02T00:00:00.000Z', expiresAt: '2026-12-09T00:00:00.000Z' }];
        return json({ id: 'i1', link: 'http://web/#invite=tok', expiresAt: '2026-12-09T00:00:00.000Z' }, 201);
      },
    });
    signedInAs('admin');
    render(<TeamView apiUrl={API} />);
    expect(await screen.findByText('mo@acme.dev')).toBeInTheDocument();
    expect(screen.getByLabelText('Aliases for Mo')).toHaveValue('Speaker 2');

    fireEvent.change(screen.getByLabelText('Invite email'), { target: { value: 'nia@acme.dev' } });
    fireEvent.change(screen.getByLabelText('Invite role'), { target: { value: 'viewer' } });
    fireEvent.click(screen.getByRole('button', { name: /create invite link/i }));
    expect(await screen.findByTestId('invite-link')).toHaveTextContent('http://web/#invite=tok');
    const post = spy.mock.calls.find(([, init]) => init?.method === 'POST')!;
    expect(JSON.parse(post[1]!.body as string)).toEqual({ email: 'nia@acme.dev', role: 'viewer' });
  });

  it('does not offer Owner to an Admin, and locks an Owner’s row', async () => {
    stubApi({ 'GET /api/members': () => json([OWNER, MEMBER]), 'GET /api/invites': () => json([]) });
    signedInAs('admin');
    render(<TeamView apiUrl={API} />);
    const memberRole = await screen.findByLabelText('Role for Mo');
    expect(within(memberRole).queryByRole('option', { name: 'Owner' })).toBeNull();
    expect(screen.getByLabelText('Role for Olive')).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Remove Olive' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Remove Olive' })).toHaveAttribute('title', 'Only an Owner can change an Owner.');
  });

  it('shows the api’s reason when a change is refused', async () => {
    stubApi({
      'GET /api/members': () => json([OWNER, MEMBER]),
      'GET /api/invites': () => json([]),
      'PATCH /api/members/u-owner': () =>
        json({ error: 'last_owner', reason: 'A team needs at least one Owner. Make someone else Owner first.' }, 409),
    });
    signedInAs('owner');
    render(<TeamView apiUrl={API} />);
    fireEvent.change(await screen.findByLabelText('Role for Olive'), { target: { value: 'admin' } });
    expect(await screen.findByRole('alert')).toHaveTextContent('A team needs at least one Owner.');
  });

  it('lets the Owner rename the team', async () => {
    stubApi({
      'GET /api/members': () => json([OWNER]),
      'GET /api/invites': () => json([]),
      'PATCH /api/team': () => json({ id: 'o1', name: 'Acme Ops' }),
    });
    signedInAs('owner');
    render(<TeamView apiUrl={API} />);
    fireEvent.change(screen.getByLabelText('Team name'), { target: { value: 'Acme Ops' } });
    fireEvent.click(screen.getByRole('button', { name: 'Rename team' }));
    await waitFor(() => expect(useSession.getState().team?.name).toBe('Acme Ops'));
  });
});
```

`apps/web/test/ProfileView.test.tsx`:

```tsx
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { ProfileView } from '../src/views/ProfileView.js';
import { useSession } from '../src/session.js';
import { authToken, setToken } from '../src/auth.js';
import { json, stubApi } from './stubApi.js';

const API = 'http://api';
const USER = { id: 'u1', email: 'priya@acme.dev', name: 'Priya' };
const TEAM = { id: 'o1', name: 'Acme' };

beforeEach(() => {
  setToken('t-old');
  useSession.setState({ status: 'user', apiUrl: API, user: USER, team: TEAM, role: 'member', aliases: [], notice: null });
});
afterEach(() => {
  vi.unstubAllGlobals();
  useSession.setState({ status: 'open', user: null, team: null, role: null, aliases: [] });
});

describe('ProfileView', () => {
  it('saves name and aliases', async () => {
    const spy = stubApi({
      'PATCH /api/me': () => json({ user: { ...USER, name: 'Priya S' }, team: TEAM, role: 'member', aliases: ['Speaker 1'] }),
    });
    render(<ProfileView apiUrl={API} />);
    fireEvent.change(screen.getByLabelText('Your name'), { target: { value: 'Priya S' } });
    fireEvent.change(screen.getByLabelText('Aliases'), { target: { value: 'Speaker 1' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save profile' }));
    await waitFor(() => expect(useSession.getState().user?.name).toBe('Priya S'));
    expect(useSession.getState().aliases).toEqual(['Speaker 1']);
    expect(JSON.parse(spy.mock.calls[0]![1]!.body as string)).toEqual({ name: 'Priya S', aliases: ['Speaker 1'] });
  });

  it('changes the password and stays signed in with the new token', async () => {
    stubApi({ 'POST /api/me/password': () => json({ token: 't-new' }) });
    render(<ProfileView apiUrl={API} />);
    fireEvent.change(screen.getByLabelText('Current password'), { target: { value: 'correct-horse-battery' } });
    fireEvent.change(screen.getByLabelText('New password'), { target: { value: 'a-brand-new-password' } });
    fireEvent.click(screen.getByRole('button', { name: 'Change password' }));
    expect(await screen.findByText('Password changed.')).toBeInTheDocument();
    expect(authToken()).toBe('t-new');
    expect(useSession.getState().status).toBe('user');
  });

  it('signs out', () => {
    render(<ProfileView apiUrl={API} />);
    fireEvent.click(screen.getByRole('button', { name: 'Sign out' }));
    expect(useSession.getState().status).toBe('signedOut');
    expect(authToken()).toBeNull();
  });
});
```

`apps/web/test/Sidebar.test.tsx`:

```tsx
import { describe, it, expect, afterEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { Sidebar } from '../src/shell/Sidebar.js';
import { useSession, type Role } from '../src/session.js';

const props = {
  route: { view: 'home' } as const,
  open: true,
  onToggleOpen: () => undefined,
  meetings: [],
  documentCount: 0,
  theme: 'dark' as const,
  onToggleTheme: () => undefined,
};
const signedInAs = (role: Role): void =>
  useSession.setState({ status: 'user', role, user: { id: 'u1', email: 'mo@acme.dev', name: 'Mo' }, team: { id: 'o1', name: 'Acme' } });

afterEach(() => {
  useSession.setState({ status: 'open', role: null, user: null, team: null });
});

describe('Sidebar', () => {
  it('shows who is signed in, with their role and team', () => {
    signedInAs('member');
    render(<Sidebar {...props} />);
    const profile = screen.getByRole('link', { name: 'My profile' });
    expect(profile).toHaveTextContent('Mo');
    expect(profile).toHaveTextContent('Member · Acme');
    expect(screen.queryByRole('link', { name: 'Team' })).toBeNull();
  });

  it('offers the Team page to Owners and Admins', () => {
    signedInAs('admin');
    render(<Sidebar {...props} />);
    expect(screen.getByRole('link', { name: 'Team' })).toHaveAttribute('href', '/?view=team');
  });

  it('shows no account outside a signed-in session', () => {
    render(<Sidebar {...props} />);
    expect(screen.queryByRole('link', { name: 'My profile' })).toBeNull();
  });
});
```

- [ ] **Step 2: Run them to see them fail**

Run (PowerShell): `Set-Location E:\clausetrace-ai; pnpm vitest run apps/web/test/TeamView.test.tsx apps/web/test/ProfileView.test.tsx apps/web/test/Sidebar.test.tsx`
Expected: FAIL — `Failed to resolve import "../src/views/TeamView.js"` and `"../src/views/ProfileView.js"`; Sidebar: `Unable to find an accessible element with the role "link" and name "My profile"`.

- [ ] **Step 3: Implement**

`apps/web/src/views/TeamView.tsx`:

```tsx
import { useEffect, useState, type JSX } from 'react';
import { Copy, Link2, Trash2, UserPlus } from 'lucide-react';
import {
  cancelInvite,
  createInvite,
  createResetLink,
  listInvites,
  listMembers,
  removeMember,
  renameTeam,
  splitAliases,
  updateMember,
  type InvitableRole,
  type PendingInvite,
  type Role,
  type TeamMember,
} from '../accountsApi.js';
import { ROLE_LABEL, useCan, useSession } from '../session.js';

const INVITABLE: InvitableRole[] = ['member', 'viewer', 'admin'];
const OWNER_LOCK = 'Only an Owner can change an Owner.';
const field =
  'rounded-xl border border-edge bg-ink-sunken px-3 py-2 text-[13px] text-fg placeholder:text-fg-faint focus:border-signal-info focus:outline-none disabled:opacity-50';
const button =
  'inline-flex items-center gap-1.5 rounded-xl border border-edge-btn bg-ink-panel px-3 py-2 text-[12px] font-medium text-fg hover:border-signal-info disabled:cursor-not-allowed disabled:opacity-40';
const errorText = (err: unknown): string => (err instanceof Error ? err.message : String(err));

/** A link that exists only now: the api keeps its hash, never the link itself. */
function CopyBox({ link, testId }: { link: string; testId: string }): JSX.Element {
  const [copied, setCopied] = useState(false);
  return (
    <div className="flex items-center gap-2 rounded-xl border border-edge bg-ink-sunken px-3 py-2">
      <code data-testid={testId} className="min-w-0 flex-1 truncate font-mono text-[12px] text-fg">
        {link}
      </code>
      <button
        type="button"
        className={button}
        onClick={() => void navigator.clipboard?.writeText(link).then(() => setCopied(true))}
      >
        <Copy className="size-3.5" aria-hidden="true" />
        {copied ? 'Copied' : 'Copy'}
      </button>
    </div>
  );
}

export function TeamView({ apiUrl }: { apiUrl: string }): JSX.Element {
  const canManage = useCan('admin');
  const actorRole = useSession((s) => s.role);
  const team = useSession((s) => s.team);
  const isOwner = actorRole === 'owner';
  const [members, setMembers] = useState<TeamMember[] | null>(null);
  const [invites, setInvites] = useState<PendingInvite[]>([]);
  const [fresh, setFresh] = useState<Record<string, string>>({});
  const [resetLinks, setResetLinks] = useState<Record<string, string>>({});
  const [aliasDrafts, setAliasDrafts] = useState<Record<string, string>>({});
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<InvitableRole>('member');
  const [teamName, setTeamName] = useState(team?.name ?? '');
  const [error, setError] = useState<string | null>(null);

  const reload = (): void => {
    void listMembers(apiUrl)
      .then((list) => {
        setMembers(list);
        useSession.setState({ members: list });
      })
      .catch((err: unknown) => setError(errorText(err)));
    void listInvites(apiUrl)
      .then(setInvites)
      .catch((err: unknown) => setError(errorText(err)));
  };

  useEffect(() => {
    if (canManage.allowed) reload();
  }, [apiUrl, canManage.allowed]);

  /** Runs a change, then re-reads the team; a refusal shows the api's reason. */
  const act = (change: Promise<unknown>): void => {
    setError(null);
    void change.then(reload).catch((err: unknown) => setError(errorText(err)));
  };

  if (!canManage.allowed) return <p className="p-8 text-sm text-fg-mid">Only Owners and Admins can manage the team.</p>;

  return (
    <div className="mx-auto flex max-w-4xl flex-col gap-6 p-6">
      <h1 className="text-[22px] font-semibold text-fg-bright">Team</h1>
      {error !== null && (
        <p role="alert" className="rounded-xl border border-signal-bad/40 bg-signal-bad/10 px-3 py-2 text-[13px] text-signal-badText">
          {error}
        </p>
      )}

      {isOwner && (
        <form
          className="flex items-end gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            act(renameTeam(apiUrl, teamName.trim()).then((t) => useSession.setState({ team: t })));
          }}
        >
          <label className="flex flex-1 flex-col gap-1 text-[12px] font-medium text-fg-mid">
            Team name
            <input className={field} value={teamName} maxLength={100} required onChange={(e) => setTeamName(e.target.value)} />
          </label>
          <button type="submit" className={button}>
            Rename team
          </button>
        </form>
      )}

      <section aria-labelledby="invite-heading" className="flex flex-col gap-3 rounded-2xl border border-edge bg-ink-panel p-4">
        <h2 id="invite-heading" className="text-[13px] font-semibold text-fg-bright">
          Invite someone
        </h2>
        <form
          className="flex flex-wrap items-end gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            setError(null);
            void createInvite(apiUrl, { email: email.trim(), role })
              .then((invite) => {
                setFresh((f) => ({ ...f, [invite.id]: invite.link }));
                setEmail('');
                reload();
              })
              .catch((err: unknown) => setError(errorText(err)));
          }}
        >
          <input
            aria-label="Invite email"
            type="email"
            required
            placeholder="name@company.com"
            className={`${field} min-w-[220px] flex-1`}
            value={email}
            onChange={(e) => setEmail(e.target.value)}
          />
          <select aria-label="Invite role" className={field} value={role} onChange={(e) => setRole(e.target.value as InvitableRole)}>
            {INVITABLE.map((r) => (
              <option key={r} value={r}>
                {ROLE_LABEL[r]}
              </option>
            ))}
          </select>
          <button type="submit" className={button}>
            <UserPlus className="size-3.5" aria-hidden="true" />
            Create invite link
          </button>
        </form>
        <p className="text-[12px] text-fg-faint">
          Copy the link and send it yourself. It works once, for 7 days, and is shown only now.
        </p>
      </section>

      <section aria-labelledby="pending-heading" className="flex flex-col gap-2">
        <h2 id="pending-heading" className="text-[13px] font-semibold text-fg-bright">
          Pending invites · {invites.length}
        </h2>
        {invites.length === 0 && <p className="text-[12px] text-fg-faint">No pending invites.</p>}
        {invites.map((i) => (
          <div key={i.id} className="flex flex-col gap-2 rounded-xl bg-ink-chip p-3">
            <div className="flex items-center justify-between gap-2 text-[13px]">
              <span>
                {i.email} · {ROLE_LABEL[i.role]} · expires {new Date(i.expiresAt).toLocaleDateString()}
              </span>
              <button type="button" className={button} aria-label={`Cancel invite for ${i.email}`} onClick={() => act(cancelInvite(apiUrl, i.id))}>
                Cancel
              </button>
            </div>
            {fresh[i.id] !== undefined ? (
              <CopyBox link={fresh[i.id]!} testId="invite-link" />
            ) : (
              <span className="text-[11px] text-fg-faint">Links are shown once. Cancel and invite again for a new one.</span>
            )}
          </div>
        ))}
      </section>

      <section aria-labelledby="members-heading" className="flex flex-col gap-2">
        <h2 id="members-heading" className="text-[13px] font-semibold text-fg-bright">
          Members{members !== null ? ` · ${members.length}` : ''}
        </h2>
        {members?.map((m) => {
          const name = m.name || m.email;
          const locked = m.role === 'owner' && !isOwner;
          const options: Role[] = locked ? ['owner'] : isOwner ? ['owner', 'admin', 'member', 'viewer'] : ['admin', 'member', 'viewer'];
          const draft = aliasDrafts[m.userId] ?? m.aliases.join(', ');
          return (
            <div key={m.userId} className="flex flex-col gap-2 rounded-xl border border-edge bg-ink-panel p-3">
              <div className="flex flex-wrap items-center gap-2">
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[13px] font-medium text-fg-bright">{name}</span>
                  <span className="block truncate text-[11px] text-fg-faint">{m.email}</span>
                </span>
                <select
                  aria-label={`Role for ${name}`}
                  className={field}
                  value={m.role}
                  disabled={locked}
                  title={locked ? OWNER_LOCK : undefined}
                  onChange={(e) => act(updateMember(apiUrl, m.userId, { role: e.target.value as Role }))}
                >
                  {options.map((r) => (
                    <option key={r} value={r}>
                      {ROLE_LABEL[r]}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  className={button}
                  aria-label={`Reset link for ${name}`}
                  disabled={locked}
                  title={locked ? OWNER_LOCK : 'Make a one-time link (24 h) to set a new password'}
                  onClick={() => {
                    setError(null);
                    void createResetLink(apiUrl, m.userId)
                      .then((r) => setResetLinks((x) => ({ ...x, [m.userId]: r.link })))
                      .catch((err: unknown) => setError(errorText(err)));
                  }}
                >
                  <Link2 className="size-3.5" aria-hidden="true" />
                </button>
                <button
                  type="button"
                  className={button}
                  aria-label={`Remove ${name}`}
                  disabled={locked}
                  title={locked ? OWNER_LOCK : `Remove ${name} from the team`}
                  onClick={() => {
                    if (window.confirm(`Remove ${name} from the team?`)) act(removeMember(apiUrl, m.userId));
                  }}
                >
                  <Trash2 className="size-3.5" aria-hidden="true" />
                </button>
              </div>
              <div className="flex gap-2">
                <input
                  aria-label={`Aliases for ${name}`}
                  className={`${field} flex-1`}
                  placeholder="Other names the transcript uses, comma-separated"
                  value={draft}
                  onChange={(e) => setAliasDrafts((d) => ({ ...d, [m.userId]: e.target.value }))}
                />
                <button
                  type="button"
                  className={button}
                  aria-label={`Save aliases for ${name}`}
                  onClick={() => act(updateMember(apiUrl, m.userId, { aliases: splitAliases(draft) }))}
                >
                  Save
                </button>
              </div>
              {resetLinks[m.userId] !== undefined && <CopyBox link={resetLinks[m.userId]!} testId="reset-link" />}
            </div>
          );
        })}
      </section>
    </div>
  );
}
```

`apps/web/src/views/ProfileView.tsx`:

```tsx
import { useState, type JSX } from 'react';
import { changePassword, splitAliases, updateProfile } from '../accountsApi.js';
import { setToken } from '../auth.js';
import { navigate } from '../nav.js';
import { applyMe, ROLE_LABEL, signOut, useSession } from '../session.js';

const field =
  'rounded-xl border border-edge bg-ink-sunken px-3 py-2 text-[13px] text-fg placeholder:text-fg-faint focus:border-signal-info focus:outline-none';
const label = 'flex flex-col gap-1 text-[12px] font-medium text-fg-mid';
const button =
  'self-start rounded-xl bg-signal-info px-4 py-2 text-[13px] font-medium text-ink hover:bg-signal-info/90 disabled:opacity-50';
const errorText = (err: unknown): string => (err instanceof Error ? err.message : String(err));

export function ProfileView({ apiUrl }: { apiUrl: string }): JSX.Element {
  const user = useSession((s) => s.user);
  const team = useSession((s) => s.team);
  const role = useSession((s) => s.role);
  const aliases = useSession((s) => s.aliases);
  const [name, setName] = useState(user?.name ?? '');
  const [aliasText, setAliasText] = useState(aliases.join(', '));
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  return (
    <div className="mx-auto flex max-w-xl flex-col gap-6 p-6">
      <div>
        <h1 className="text-[22px] font-semibold text-fg-bright">My profile</h1>
        <p className="text-[13px] text-fg-mid">
          {user?.email} · {role !== null ? ROLE_LABEL[role] : ''} · {team?.name}
        </p>
      </div>
      {message !== null && (
        <p role="status" className="rounded-xl bg-ink-chip px-3 py-2 text-[13px] text-fg">
          {message}
        </p>
      )}
      {error !== null && (
        <p role="alert" className="rounded-xl border border-signal-bad/40 bg-signal-bad/10 px-3 py-2 text-[13px] text-signal-badText">
          {error}
        </p>
      )}

      <form
        className="flex flex-col gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          setError(null);
          void updateProfile(apiUrl, { name: name.trim(), aliases: splitAliases(aliasText) })
            .then((me) => {
              applyMe(me);
              setMessage('Profile saved.');
            })
            .catch((err: unknown) => setError(errorText(err)));
        }}
      >
        <label className={label}>
          Your name
          <input className={field} value={name} maxLength={100} required onChange={(e) => setName(e.target.value)} />
        </label>
        <label className={label}>
          Aliases
          <input
            className={field}
            value={aliasText}
            placeholder="Names the transcript may use for you, comma-separated"
            onChange={(e) => setAliasText(e.target.value)}
          />
        </label>
        <button type="submit" className={button}>
          Save profile
        </button>
      </form>

      <form
        className="flex flex-col gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          setError(null);
          if (next.length < 10) {
            setError('Use at least 10 characters.');
            return;
          }
          void changePassword(apiUrl, current, next)
            .then(({ token }) => {
              // The old token died with the old password; this one replaces it.
              setToken(token);
              setCurrent('');
              setNext('');
              setMessage('Password changed.');
            })
            .catch((err: unknown) => setError(errorText(err)));
        }}
      >
        <label className={label}>
          Current password
          <input className={field} type="password" autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} />
        </label>
        <label className={label}>
          New password
          <input className={field} type="password" autoComplete="new-password" value={next} onChange={(e) => setNext(e.target.value)} />
        </label>
        <button type="submit" className={button}>
          Change password
        </button>
      </form>

      <button
        type="button"
        className="self-start rounded-xl border border-edge-btn px-4 py-2 text-[13px] font-medium text-fg hover:border-signal-bad"
        onClick={() => {
          signOut(null);
          navigate({ view: 'signin' });
        }}
      >
        Sign out
      </button>
    </div>
  );
}
```

In `apps/web/src/shell/Sidebar.tsx`:
1. Add `Users` to the `lucide-react` import (lines 2-14), and after line 18 add:

```tsx
import { initials } from '../speakers.js';
import { ROLE_LABEL, roleAtLeast, useSession } from '../session.js';
```

2. After `NAV` (line 36) add:

```tsx
/** Owners and Admins only: the api refuses everyone else anyway. */
const TEAM_NAV: { route: Route; label: string; icon: typeof Home } = { route: { view: 'team' }, label: 'Team', icon: Users };
```

3. After `const dark = theme === 'dark';` (line 56) add:

```tsx
  const status = useSession((s) => s.status);
  const user = useSession((s) => s.user);
  const team = useSession((s) => s.team);
  const role = useSession((s) => s.role);
  const nav = status === 'user' && role !== null && roleAtLeast(role, 'admin') ? [...NAV, TEAM_NAV] : NAV;
```

4. Line 101 `{NAV.map(({ route: target, label, icon: Icon }) => {` becomes `{nav.map(({ route: target, label, icon: Icon }) => {`.

5. The footer `<div className="border-t border-edge p-3">` (line 170) becomes `<div className="flex flex-col gap-1 border-t border-edge p-3">` and, before its theme `<button`, add:

```tsx
        {status === 'user' && user !== null && role !== null && team !== null && (
          <a
            {...linkProps({ view: 'profile' })}
            aria-label="My profile"
            title="My profile"
            aria-current={route.view === 'profile' ? 'page' : undefined}
            className={`flex items-center gap-2.5 rounded-xl px-2.5 py-2 hover:bg-ink-chip ${open ? '' : 'justify-center'}`}
          >
            <span
              aria-hidden="true"
              className="flex size-7 flex-none items-center justify-center rounded-full bg-signal-info/20 text-[11px] font-semibold text-signal-info"
            >
              {initials(user.name || user.email)}
            </span>
            {open && (
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[13px] font-medium text-fg-bright">{user.name || user.email}</span>
                <span className="block truncate text-[11px] text-fg-faint">
                  {ROLE_LABEL[role]} · {team.name}
                </span>
              </span>
            )}
          </a>
        )}
```

In `apps/web/src/App.tsx`:
1. Add `UserRound` to the `lucide-react` import (line 2) and the imports:

```tsx
import { TeamView } from './views/TeamView.js';
import { ProfileView } from './views/ProfileView.js';
```

2. In `Shell` add `const status = useSession((s) => s.status);` after `const sessionTeam = …`, and in the view switch insert before the final `) : (` that renders `<Landing` (line 150):

```tsx
          ) : route.view === 'team' ? (
            status === 'user' ? <TeamView apiUrl={API_URL} /> : <NeedsAccount what="the team" />
          ) : route.view === 'profile' ? (
            status === 'user' ? <ProfileView apiUrl={API_URL} /> : <NeedsAccount what="your profile" />
```

3. Add below `NeedsTeam`:

```tsx
function NeedsAccount({ what }: { what: string }): JSX.Element {
  return <p className="p-8 text-sm text-fg-mid">Sign in with your account to see {what}.</p>;
}
```

4. In `MobileBar`, add `const status = useSession((s) => s.status);` as the first line of its body, and after the theme toggle `<button>` (line 202) add:

```tsx
      {status === 'user' && (
        <a {...linkProps({ view: 'profile' })} aria-label="Profile" className="rounded-lg p-2 text-fg-mid">
          <UserRound className="size-4" />
        </a>
      )}
```

- [ ] **Step 4: Run the tests to see them pass**

Run (PowerShell): `Set-Location E:\clausetrace-ai; pnpm vitest run apps/web; pnpm --filter @clausetrace/web typecheck`
Expected: PASS — TeamView 5, ProfileView 3, Sidebar 3, every other web test green; typecheck exits 0.

- [ ] **Step 5: Commit**

```bash
git add apps/web/src/views/TeamView.tsx apps/web/src/views/ProfileView.tsx apps/web/src/shell/Sidebar.tsx apps/web/src/App.tsx apps/web/test/TeamView.test.tsx apps/web/test/ProfileView.test.tsx apps/web/test/Sidebar.test.tsx
git commit -m "feat(web): Team page for Owners and Admins, My profile, and who is signed in on the sidebar" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

## Task 12: "This is <member>" on unmatched transcript speakers

**Files:**
- Create: `apps/web/src/components/SpeakerAlias.tsx`
- Modify: `apps/web/src/panels/TranscriptPanel.tsx:17` (import) and `:304-306` (speaker name)
- Test: `apps/web/test/SpeakerAlias.test.tsx`; append one test to `apps/web/test/TranscriptPanel.test.tsx`

**Interfaces:**
- Consumes: `useSession`, `useCan`, `loadMembers`, `addAlias` (Task 9 `session.ts`); `TeamMember` (Task 9 `accountsApi.ts`); `PATCH /api/members/:userId {aliases}` (Task 6; Admin+).
- Produces: `matchMember(speaker: string, members: TeamMember[]): TeamMember | null` (case- and space-insensitive match on name or any alias — the later tasks stage can reuse it for owner matching); `SpeakerAlias({ speaker }: { speaker: string }): JSX.Element | null` — renders nothing unless the session is an Owner/Admin account and the speaker matches no member.

- [ ] **Step 1: Write the failing tests**

`apps/web/test/SpeakerAlias.test.tsx`:

```tsx
import { describe, it, expect, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { matchMember, SpeakerAlias } from '../src/components/SpeakerAlias.js';
import { useSession, type Role } from '../src/session.js';
import type { TeamMember } from '../src/accountsApi.js';
import { json, stubApi } from './stubApi.js';

const API = 'http://api';
const PRIYA: TeamMember = {
  userId: 'u-p',
  orgId: 'o1',
  email: 'priya@acme.dev',
  name: 'Priya',
  role: 'member',
  aliases: ['PS'],
  joinedAt: '2026-12-01T00:00:00.000Z',
};

function signedInAs(role: Role, members: TeamMember[] | null = [PRIYA]): void {
  useSession.setState({
    status: 'user',
    apiUrl: API,
    role,
    user: { id: 'u-admin', email: 'ada@acme.dev', name: 'Ada' },
    team: { id: 'o1', name: 'Acme' },
    members,
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
  useSession.setState({ status: 'open', role: null, user: null, team: null, members: null });
});

describe('matchMember', () => {
  it('matches a name or an alias, ignoring case and surrounding spaces', () => {
    expect(matchMember(' priya ', [PRIYA])?.userId).toBe('u-p');
    expect(matchMember('ps', [PRIYA])?.userId).toBe('u-p');
    expect(matchMember('Speaker 2', [PRIYA])).toBeNull();
  });
});

describe('SpeakerAlias', () => {
  it('lets an Admin say who an unmatched speaker is, adding the name to that member’s aliases', async () => {
    const spy = stubApi({ 'PATCH /api/members/u-p': () => json({ ...PRIYA, aliases: ['PS', 'Speaker 2'] }) });
    signedInAs('admin');
    render(<SpeakerAlias speaker="Speaker 2" />);
    fireEvent.click(screen.getByRole('button', { name: 'Who is Speaker 2?' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'This is Priya' }));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Who is Speaker 2?' })).toBeNull());
    expect(JSON.parse(spy.mock.calls[0]![1]!.body as string)).toEqual({ aliases: ['PS', 'Speaker 2'] });
    expect(useSession.getState().members?.[0]?.aliases).toEqual(['PS', 'Speaker 2']);
  });

  it('offers nothing for a speaker who is already a member', () => {
    signedInAs('admin');
    render(<SpeakerAlias speaker="Priya" />);
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('offers nothing to a Member or a Viewer', () => {
    signedInAs('member');
    render(<SpeakerAlias speaker="Speaker 2" />);
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('offers nothing outside a signed-in account', () => {
    render(<SpeakerAlias speaker="Speaker 2" />);
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('loads the team the first time it is needed', async () => {
    stubApi({ 'GET /api/members': () => json([PRIYA]) });
    signedInAs('owner', null);
    render(<SpeakerAlias speaker="Speaker 2" />);
    expect(await screen.findByRole('button', { name: 'Who is Speaker 2?' })).toBeInTheDocument();
  });
});
```

Append inside `describe('TranscriptPanel', …)` in `apps/web/test/TranscriptPanel.test.tsx` (add `import { useSession } from '../src/session.js';` to its imports):

```tsx
  it('offers an Admin "Who is …?" beside a speaker who is not a member yet', () => {
    useSession.setState({ status: 'user', role: 'admin', members: [] });
    useMeetingStore.getState().enqueue(ev('a', '100-0', 'checkout is down', true));
    useMeetingStore.getState().flush();
    render(<TranscriptPanel />);
    expect(screen.getByRole('button', { name: 'Who is Priya?' })).toBeInTheDocument();
    useSession.setState({ status: 'open', role: null, members: null });
  });
```

- [ ] **Step 2: Run them to see them fail**

Run (PowerShell): `Set-Location E:\clausetrace-ai; pnpm vitest run apps/web/test/SpeakerAlias.test.tsx apps/web/test/TranscriptPanel.test.tsx`
Expected: FAIL — `Failed to resolve import "../src/components/SpeakerAlias.js"`; the TranscriptPanel case cannot find the `Who is Priya?` button.

- [ ] **Step 3: Implement**

`apps/web/src/components/SpeakerAlias.tsx`:

```tsx
import { useEffect, useState, type JSX } from 'react';
import { UserPlus } from 'lucide-react';
import type { TeamMember } from '../accountsApi.js';
import { addAlias, loadMembers, useCan, useSession } from '../session.js';

const norm = (s: string): string => s.trim().toLowerCase();

/** The member a transcript name refers to: their name or one of their aliases. */
export function matchMember(speaker: string, members: TeamMember[]): TeamMember | null {
  const s = norm(speaker);
  return members.find((m) => norm(m.name) === s || m.aliases.some((a) => norm(a) === s)) ?? null;
}

/**
 * "Speaker 2" or a Discord nickname nobody recognises: an Owner or Admin says who it is,
 * and the name becomes that member's alias, so every later meeting knows them.
 */
export function SpeakerAlias({ speaker }: { speaker: string }): JSX.Element | null {
  const status = useSession((s) => s.status);
  const members = useSession((s) => s.members);
  const can = useCan('admin');
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const eligible = status === 'user' && can.allowed;

  useEffect(() => {
    if (eligible && members === null) void loadMembers();
  }, [eligible, members]);

  if (!eligible || members === null || matchMember(speaker, members) !== null) return null;

  return (
    <span className="relative">
      <button
        type="button"
        aria-label={`Who is ${speaker}?`}
        aria-haspopup="menu"
        aria-expanded={open}
        title="Tell ClauseTrace which team member this is"
        onClick={() => setOpen((o) => !o)}
        className="flex items-center gap-1 rounded-full border border-edge px-1.5 py-0.5 text-[10px] text-fg-faint hover:border-signal-info hover:text-signal-info"
      >
        <UserPlus className="size-3" aria-hidden="true" />
        Who is this?
      </button>
      {open && (
        <ul
          role="menu"
          aria-label={`Who is ${speaker}?`}
          className="absolute left-0 top-6 z-20 min-w-[180px] rounded-xl border border-edge bg-ink-panel p-1 shadow-lg"
        >
          {members.length === 0 && <li className="px-2 py-1.5 text-[12px] text-fg-faint">No members yet.</li>}
          {members.map((m) => (
            <li key={m.userId} role="none">
              <button
                type="button"
                role="menuitem"
                className="w-full rounded-lg px-2 py-1.5 text-left text-[12px] text-fg hover:bg-ink-chip"
                onClick={() => {
                  setError(null);
                  void addAlias(m.userId, speaker)
                    .then(() => setOpen(false))
                    .catch((err: unknown) => setError(err instanceof Error ? err.message : String(err)));
                }}
              >
                This is {m.name || m.email}
              </button>
            </li>
          ))}
        </ul>
      )}
      {error !== null && (
        <span role="alert" className="ml-1 text-[10px] text-signal-badText">
          {error}
        </span>
      )}
    </span>
  );
}
```

In `apps/web/src/panels/TranscriptPanel.tsx` add after line 17:

```tsx
import { SpeakerAlias } from '../components/SpeakerAlias.js';
```

and directly after the speaker-name `</span>` (line 306, the one closing `{g.speaker ?? '—'}`) add:

```tsx
                    {g.speaker !== null && <SpeakerAlias speaker={g.speaker} />}
```

- [ ] **Step 4: Run the tests to see them pass**

Run (PowerShell): `Set-Location E:\clausetrace-ai; pnpm vitest run apps/web; pnpm --filter @clausetrace/web typecheck`
Expected: PASS — SpeakerAlias 6 tests, TranscriptPanel all green including the new case; typecheck exits 0.

- [ ] **Step 5: Commit**

```bash
git add apps/web/src/components/SpeakerAlias.tsx apps/web/src/panels/TranscriptPanel.tsx apps/web/test/SpeakerAlias.test.tsx apps/web/test/TranscriptPanel.test.tsx
git commit -m "feat(web): an Admin names an unmatched transcript speaker, adding it to that member's aliases" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

## Task 13: Discord `/clausetrace dashboard` links to the sign-in page

**Files:**
- Modify: `apps/ingest-worker/src/bot/handler.ts:36-45` (`BotDeps`), `:159-164` (`dashboard()`); `apps/ingest-worker/src/index.ts:123-129` (`startBot` deps)
- Test: `apps/ingest-worker/test/bot-dashboard.test.ts`

**Interfaces:**
- Consumes: `startBot`, `BotDeps` (`bot/handler.ts`); `FakeDiscordGateway` (`test/fakes/discord.js`), `FakeMeetingsApi` (`test/fakes/meetings-api.js`); the web route `?view=signin` (Task 9).
- Produces: `BotDeps.signInLink?: string`. When set, the dashboard reply is the sign-in link and never a token link. The worker sets it to `${WEB_URL}/?view=signin` whenever it has an `API_TOKEN` (auth on). Join/end replies keep `createLinker`, which already falls back to the bare meeting URL once `/api/links` refuses (`403 links_disabled`), and the web app shows sign-in for a bare URL.

- [ ] **Step 1: Write the failing test**

`apps/ingest-worker/test/bot-dashboard.test.ts`:

```ts
import { describe, it, expect } from 'vitest';
import { startBot } from '../src/bot/handler.js';
import { FakeDiscordGateway } from './fakes/discord.js';
import { FakeMeetingsApi } from './fakes/meetings-api.js';

describe('/clausetrace dashboard with accounts on', () => {
  it('links to the sign-in page privately, never to a token link', async () => {
    const gateway = new FakeDiscordGateway();
    await startBot(gateway, {
      api: new FakeMeetingsApi(),
      dashboardLink: () => 'http://dash/#t=tok',
      signInLink: 'http://dash/?view=signin',
    });
    const reply = await gateway.invoke({ kind: 'dashboard', userId: 'u1', voiceChannel: null });
    expect(reply.ephemeral).toBe(true);
    expect(reply.text).toContain('http://dash/?view=signin');
    expect(reply.text).not.toContain('#t=');
    expect(reply.text).toMatch(/ask your team's admin for an invite/i);
  });
});
```

- [ ] **Step 2: Run it to see it fail**

Run: `pnpm vitest run apps/ingest-worker/test/bot-dashboard.test.ts`
Expected: FAIL — `expected 'Your team's dashboard: http://dash/#t=tok…' to contain 'http://dash/?view=signin'`.

- [ ] **Step 3: Implement**

In `apps/ingest-worker/src/bot/handler.ts` add to `BotDeps` (after `dashboardLink`, line 39):

```ts
  /**
   * With accounts on, the team's front door is the sign-in page: the dashboard command
   * links there instead of handing out a token link.
   */
  signInLink?: string;
```

and replace `dashboard()` (lines 159-164) with:

```ts
  async function dashboard(): Promise<BotReply> {
    if (deps.signInLink !== undefined) {
      return privately(
        `Sign in to your team's dashboard: ${deps.signInLink}\n` +
          "No account yet? Ask your team's admin for an invite.",
      );
    }
    return privately(
      `Your team's dashboard: ${await deps.dashboardLink(null)}\n` +
        'The link works for 30 days. Share it only inside the team.',
    );
  }
```

In `apps/ingest-worker/src/index.ts`, in the `startBot(discord, { … })` deps (after `dashboardLink: createLinker({ webUrl, mint: () => api.link() }),`, line 125) add:

```ts
    // A token means the api runs with auth, so accounts exist: point people at sign-in.
    ...(env.API_TOKEN ? { signInLink: `${webUrl}/?view=signin` } : {}),
```

- [ ] **Step 4: Run the tests to see them pass**

Run: `pnpm vitest run apps/ingest-worker/test/bot-dashboard.test.ts apps/ingest-worker/test/bot-handler.test.ts apps/ingest-worker/test/links.test.ts; pnpm --filter @clausetrace/ingest-worker typecheck`
Expected: PASS — the new test plus the existing handler and links tests (their deps have no `signInLink`, so the old reply stands); typecheck exits 0.

- [ ] **Step 5: Commit**

```bash
git add apps/ingest-worker/src/bot/handler.ts apps/ingest-worker/src/index.ts apps/ingest-worker/test/bot-dashboard.test.ts
git commit -m "feat(worker): /clausetrace dashboard points to the sign-in page when accounts are on" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

## Task 14: End-to-end: owner signs in, invites, teammate accepts and sees the team

**Files:**
- Create: `e2e/accounts.spec.ts`

**Interfaces:**
- Consumes: `scripts/create-owner.mjs` (Task 8) against the built api; the running api (with `AUTH_JWT_SECRET`, `WEB_URL`) and web (with `VITE_API_URL`); UI labels from Tasks 9-11: `Your name`, `Password`, `Confirm password`, `Set password`, `Join team`, `Sign in to ClauseTrace`, `Email`, `Sign in`, `My profile`, `Sign out`, `Team`, `Invite email`, `Invite role`, `Create invite link`, test id `invite-link`.
- Produces: a Playwright spec that skips unless `ACCOUNTS_WEB_URL` is set (the existing skeleton e2e runs the api without auth).

- [ ] **Step 1: Write the spec**

`e2e/accounts.spec.ts`:

```ts
// Accounts, end to end (spec 2026-12-02 §Testing, stage 1 part). Needs an api WITH auth
// and a web build pointed at it, so it skips unless ACCOUNTS_WEB_URL is set. PowerShell,
// from E:\clausetrace-ai, after `docker compose up -d` and
// `pnpm -r --filter "./packages/*" --filter "./apps/*" build`:
//
//   terminal 1: $env:AUTH_JWT_SECRET='e2e-accounts-secret-0123456789abcdef'; $env:PORT='8081'; $env:WEB_URL='http://localhost:5174'; node apps/api/dist/index.js
//   terminal 2: $env:VITE_API_URL='http://localhost:8081'; pnpm --filter @clausetrace/web exec vite --port 5174 --strictPort
//   terminal 3: $env:ACCOUNTS_WEB_URL='http://localhost:5174'; pnpm --filter @clausetrace/e2e exec playwright test accounts.spec.ts
//
// The api and this spec use the same DATABASE_URL (default: localhost:5433/clausetrace_test).
import { test, expect } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';

const ROOT = resolve(import.meta.dirname, '..');
const WEB = process.env.ACCOUNTS_WEB_URL;
const stamp = Date.now();
const TEAM = `E2E Team ${stamp}`;
const OWNER_EMAIL = `owner-${stamp}@e2e.test`;
const MATE_EMAIL = `mate-${stamp}@e2e.test`;
const PASSWORD = 'correct-horse-battery';

test.describe.serial('accounts', () => {
  test.skip(!WEB, 'set ACCOUNTS_WEB_URL: see the header of this file');

  test('owner sets a password, signs in, invites; the teammate accepts and sees the team', async ({ browser }) => {
    const out = execFileSync(process.execPath, ['scripts/create-owner.mjs', OWNER_EMAIL, TEAM], {
      cwd: ROOT,
      encoding: 'utf8',
      env: { ...process.env, WEB_URL: WEB, PUBLIC_URL: WEB },
    });
    const setPasswordLink = /Link:\s+(\S+)/.exec(out)?.[1];
    expect(setPasswordLink).toBeDefined();

    // The root Owner's one-time link.
    const owner = await (await browser.newContext()).newPage();
    await owner.goto(setPasswordLink!);
    await expect(owner.getByRole('heading', { name: `Set your password for ${TEAM}` })).toBeVisible();
    await owner.getByLabel('Your name').fill('Olive Owner');
    await owner.getByLabel('Password', { exact: true }).fill(PASSWORD);
    await owner.getByLabel('Confirm password').fill(PASSWORD);
    await owner.getByRole('button', { name: 'Set password' }).click();
    await expect(owner.getByRole('link', { name: 'My profile' })).toContainText('Olive Owner');

    // Out, and back in through the sign-in page.
    await owner.getByRole('link', { name: 'My profile' }).click();
    await owner.getByRole('button', { name: 'Sign out' }).click();
    await expect(owner.getByRole('heading', { name: 'Sign in to ClauseTrace' })).toBeVisible();
    await owner.getByLabel('Email').fill(OWNER_EMAIL);
    await owner.getByLabel('Password', { exact: true }).fill(PASSWORD);
    await owner.getByRole('button', { name: 'Sign in', exact: true }).click();
    await expect(owner.getByRole('link', { name: 'My profile' })).toContainText(`Owner · ${TEAM}`);

    // Invite a Member.
    await owner.getByRole('link', { name: 'Team', exact: true }).click();
    await owner.getByLabel('Invite email').fill(MATE_EMAIL);
    await owner.getByLabel('Invite role').selectOption('member');
    await owner.getByRole('button', { name: 'Create invite link' }).click();
    const inviteLink = (await owner.getByTestId('invite-link').textContent())?.trim();
    expect(inviteLink).toContain('#invite=');

    // The teammate, in a browser of their own.
    const mate = await (await browser.newContext()).newPage();
    await mate.goto(inviteLink!);
    await expect(mate.getByRole('heading', { name: `Join ${TEAM}` })).toBeVisible();
    await mate.getByLabel('Your name').fill('Mo Mate');
    await mate.getByLabel('Password', { exact: true }).fill(PASSWORD);
    await mate.getByLabel('Confirm password').fill(PASSWORD);
    await mate.getByRole('button', { name: 'Join team' }).click();
    const mateProfile = mate.getByRole('link', { name: 'My profile' });
    await expect(mateProfile).toContainText('Mo Mate');
    await expect(mateProfile).toContainText(`Member · ${TEAM}`);
    await expect(mate.getByRole('link', { name: 'Team', exact: true })).toHaveCount(0);

    // The Owner sees the new member on the Team page.
    await owner.reload();
    await expect(owner.getByText(MATE_EMAIL)).toBeVisible();

    // The invite was single-use.
    const again = await (await browser.newContext()).newPage();
    await again.goto(inviteLink!);
    await expect(again.getByRole('heading', { name: 'This link no longer works' })).toBeVisible();
  });
});
```

- [ ] **Step 2: Run it without the stack to see it skip, then against the stack to see it pass**

Run: `pnpm --filter @clausetrace/e2e exec playwright test accounts.spec.ts`
Expected: `1 skipped` (no `ACCOUNTS_WEB_URL`).

Run the three terminals from the spec header.
Expected: `1 passed`. A failure before the "Invite a Member" step points at Tasks 8-9; after it, at Tasks 6 and 11.

- [ ] **Step 3: Full verification of the stage**

Run: `pnpm vitest run apps/api apps/ingest-worker; pnpm --filter @clausetrace/api typecheck; pnpm --filter @clausetrace/ingest-worker typecheck`
Run (PowerShell): `Set-Location E:\clausetrace-ai; pnpm vitest run apps/web; pnpm --filter @clausetrace/web typecheck; pnpm -r --filter "./packages/*" --filter "./apps/*" build`
Expected: every suite green, every typecheck and the build exit 0.

- [ ] **Step 4: Commit**

```bash
git add e2e/accounts.spec.ts
git commit -m "test(e2e): owner sets a password, signs in and invites; the teammate joins and sees the team" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

## Decisions where the spec was silent

These are resolved in the tasks above; review them before executing.

1. **Legacy link power while `AUTH_ALLOW_LINKS=on`:** a link acts as a Member (what a link could do before: everything but minting links), not as a Viewer.
2. **`AUTH_ALLOW_LINKS` default:** off whenever the variable is not `on` (static), rather than "on until the first user exists" (the shared test database always has users).
3. **Set-password links** (root Owner, admin reset) live in a fourth table, `password_links`, with the invite mechanism (sha-256, one use, 24 h); a newer link kills older ones for that person.
4. **Copying a pending invite:** the token is stored hashed and shown once, so "copy" is available only for invites created in the current page visit; older ones offer Cancel and a new invite.
5. **`GET /api/members`** is open to every role (later stages need it for owners and "My tasks"); the Team page itself is Owner/Admin only.
6. **Admins may edit an Owner's aliases** (naming isn't power); changing an Owner's role, removing an Owner or making their reset link is Owner-only.
7. **Rename team:** the role matrix grants it to Owners but lists no endpoint, so `PATCH /api/team {name}` (Owner) is added with a field on the Team page.
8. **No disable endpoint in stage 1:** `disabled_at` is honoured by login and the authenticator; the last-Owner invariant guards demote and remove, the only paths that exist.
9. **Several teams per person:** login takes an optional `orgId`, else the team joined first; there is no team switcher yet.
10. **Password change** returns a fresh token (the old one dies with the token_version bump), and does not close sockets; only removal closes sockets (spec wording). Role changes reach open sockets on their next state change.
11. **Roles come from the database on every (cached) request**; the `role` claim is informational.
12. **Invite and reset links carry the token in the URL fragment** (`/#invite=`, `/#reset=`), like the old `#t=` links, so no server log sees it; the base URL is `WEB_URL`, then `PUBLIC_URL`.
13. **`create-owner.mjs --org`** keeps the existing team's name (`invite-team.mjs` finds teams by name); the Owner can rename it in the app.
14. **Accepting an invite with an email that already has an account** requires that account's password; the name field is then ignored.
15. **Rate limit** counts every login attempt (not only failures) per `req.ip` + lower-cased email; `trust proxy` is set to `loopback, uniquelocal` so `req.ip` is the browser behind Caddy.
16. **`consent` and `consume`** need Member (the worker's service token passes); POST reads (`ask`, `brief`, `search`, `study`) need only a signed-in role.
17. **Discord:** the dashboard command shows the sign-in link only when the worker has an `API_TOKEN` (auth on); join/end replies keep their meeting links, which fall back to bare URLs once links are disabled.
