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

/** A refused request, with the status so a page can tell a gone link (410) from a server fault. */
export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

/** The api's own words when it gives them (a 403's reason, a 410's message). */
async function failure(res: Response): Promise<never> {
  const body = (await res.json().catch(() => ({}))) as { message?: string; reason?: string; error?: string };
  throw new ApiError(body.message ?? body.reason ?? body.error ?? `Request failed (${res.status})`, res.status);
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

/** Null when the stored token is no longer accepted. Throws on anything else, a 503 included: that is not a sign-out. */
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
