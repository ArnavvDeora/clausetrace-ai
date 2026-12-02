import type { Express, Response } from 'express';
import { z } from 'zod';
import { hashPassword, passwordProblem, verifyPassword } from '../auth/password.js';
import { INVITABLE_ROLES, requireRole, ROLES } from '../auth/roles.js';
import { accountLink } from '../auth/tokens.js';
import {
  changeMemberRole,
  claimInvite,
  consumePasswordLink,
  countMemberships,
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
import { accountOf, failed, issueSession, limiterOf, TOO_MANY, type AccountRouteDeps } from './accounts.js';

export const INVITE_GONE = 'This invite has expired or was already used. Ask your admin for a new link.';
export const LINK_GONE = 'This link has expired or was already used. Ask your admin for a new link.';
export const LAST_OWNER = 'A team needs at least one Owner. Make someone else Owner first.';
export const OWNER_ONLY = 'Only an Owner can make or change an Owner.';
const EMAIL_TAKEN = 'An account with this email already exists. Sign in instead.';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Tokens travel in the body, never the path: the reverse proxy logs request paths.
const TokenField = z.string().min(1).max(200);
const TokenSchema = z.object({ token: TokenField });
const AcceptSchema = z.object({ token: TokenField, name: z.string().trim().min(1).max(100), password: z.string().max(1000) });
const SetPasswordSchema = z.object({
  token: TokenField,
  password: z.string().max(1000),
  name: z.string().trim().min(1).max(100).optional(),
});
const InviteSchema = z.object({ email: z.string().trim().email().max(320), role: z.enum(INVITABLE_ROLES) });
const MemberPatchSchema = z
  .object({ role: z.enum(ROLES).optional(), aliases: z.array(z.string().max(80)).max(20).optional() })
  .refine((b) => b.role !== undefined || b.aliases !== undefined);
const TeamSchema = z.object({ name: z.string().trim().min(1).max(100) });

const isUniqueViolation = (err: unknown): boolean => (err as { code?: string } | null)?.code === '23505';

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

  app.post('/api/invites/lookup', (req, res) => {
    if (off(res)) return;
    const body = TokenSchema.safeParse(req.body);
    if (!body.success) {
      res.status(400).json({ error: 'invalid_body' });
      return;
    }
    void findInvite(deps.pool, body.data.token)
      .then((invite) =>
        invite === null ? gone(res) : res.json({ team: invite.teamName, role: invite.role, email: invite.email, expiresAt: invite.expiresAt }),
      )
      .catch(failed(res, 500, 'read_failed', 'invite read'));
  });

  app.post('/api/invites/accept', (req, res) => {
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
      const invite = await findInvite(deps.pool, parsed.data.token);
      if (invite === null) {
        gone(res);
        return;
      }
      // The account is looked up by the invite's own email, so whoever signs in here is the invited address.
      const existing = await findUserByEmail(deps.pool, invite.email);
      if (existing !== null && existing.passwordHash === null) {
        res.status(403).json({ error: 'no_password', message: 'This account has no password yet. Ask your admin for a set-password link.' });
        return;
      }
      if (existing !== null && !limiterOf(deps).hit(`${req.ip ?? ''}|${invite.email.toLowerCase()}`)) {
        res.status(429).json({ error: 'too_many_attempts', message: TOO_MANY });
        return;
      }
      if (existing !== null && !(await verifyPassword(parsed.data.password, existing.passwordHash!))) {
        res.status(403).json({ error: 'wrong_password', message: 'This email already has a ClauseTrace account. Use its password to join.' });
        return;
      }
      let claimed: { userId: string; orgId: string } | null;
      try {
        claimed = await claimInvite(
          deps.pool,
          invite.id,
          existing !== null
            ? { userId: existing.id }
            : { name: parsed.data.name, passwordHash: await hashPassword(parsed.data.password) },
        );
      } catch (err) {
        // The email got an account between the lookup and the claim.
        if (isUniqueViolation(err)) {
          res.status(409).json({ error: 'email_taken', message: EMAIL_TAKEN });
          return;
        }
        throw err;
      }
      if (claimed === null) {
        gone(res);
        return;
      }
      const session = await issueSession(deps.pool, deps.secret, claimed.userId, claimed.orgId);
      if (session === null) {
        res.status(401).json({ error: 'unauthorized' });
        return;
      }
      res.json(session);
    })().catch(failed(res, 500, 'accept_failed', 'invite accept'));
  });

  app.post('/api/password-links/lookup', (req, res) => {
    if (off(res)) return;
    const body = TokenSchema.safeParse(req.body);
    if (!body.success) {
      res.status(400).json({ error: 'invalid_body' });
      return;
    }
    void findPasswordLink(deps.pool, body.data.token)
      .then((link) => (link === null ? linkGone(res) : res.json({ team: link.teamName, email: link.email, name: link.name })))
      .catch(failed(res, 500, 'read_failed', 'password link read'));
  });

  app.post('/api/password-links/use', (req, res) => {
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
      const used = await consumePasswordLink(deps.pool, parsed.data.token, {
        passwordHash: await hashPassword(parsed.data.password),
        ...(parsed.data.name !== undefined ? { name: parsed.data.name } : {}),
      });
      if (used === null) {
        linkGone(res);
        return;
      }
      deps.authenticator?.invalidateUser(used.userId);
      const session = await issueSession(deps.pool, deps.secret, used.userId, used.orgId);
      if (session === null) {
        res.status(401).json({ error: 'unauthorized' });
        return;
      }
      res.json(session);
    })().catch(failed(res, 500, 'set_password_failed', 'set password'));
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
    })().catch(failed(res, 500, 'invite_failed', 'invite create'));
  });

  app.get('/api/invites', requireRole('admin'), (req, res) => {
    const who = accountOf(req, res);
    if (who === null) return;
    void listPendingInvites(deps.pool, who.orgId)
      .then((invites) => res.json(invites))
      .catch(failed(res, 500, 'read_failed', 'invite list'));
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
      .catch(failed(res, 500, 'revoke_failed', 'invite revoke'));
  });

  app.get('/api/members', requireRole('viewer'), (req, res) => {
    const who = accountOf(req, res);
    if (who === null) return;
    void listMembers(deps.pool, who.orgId)
      .then((members) => res.json(members))
      .catch(failed(res, 500, 'read_failed', 'member list'));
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
        const outcome = await changeMemberRole(deps.pool, who.orgId, userId, role, who.role);
        if (outcome === 'forbidden') {
          res.status(403).json({ error: 'forbidden', reason: OWNER_ONLY });
          return;
        }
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
    })().catch(failed(res, 500, 'update_failed', 'member update'));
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
      const outcome = await removeMember(deps.pool, who.orgId, userId, who.role);
      if (outcome === 'forbidden') {
        res.status(403).json({ error: 'forbidden', reason: OWNER_ONLY });
        return;
      }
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
    })().catch(failed(res, 500, 'remove_failed', 'member remove'));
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
      // A password is global to the person: a link here would also unlock their other teams.
      if ((await countMemberships(deps.pool, userId)) > 1) {
        res.status(409).json({
          error: 'multi_team_account',
          message: 'This person belongs to another team too, so only they can change their password (My profile → Password).',
        });
        return;
      }
      const link = await createPasswordLink(deps.pool, { userId, orgId: who.orgId, createdBy: who.userId });
      res.status(201).json({ link: accountLink(deps.webUrl, 'reset', link.token), expiresAt: link.expiresAt });
    })().catch(failed(res, 500, 'reset_failed', 'reset link'));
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
      .catch(failed(res, 500, 'rename_failed', 'team rename'));
  });
}
