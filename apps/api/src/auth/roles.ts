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
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- params stay typed by the route path, not by this guard
export function requireRole(min: Role): RequestHandler<any> {
  return (req: Request, res: Response, next: NextFunction) => {
    if (checkRole(req, res, min)) next();
  };
}
