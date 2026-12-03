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
