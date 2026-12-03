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
  /** The sign-in notice is about an api fault, not a refusal: offer "Try again". */
  canRetry: boolean;
  /** The team, loaded on demand (Team page, transcript speaker matching). */
  members: TeamMember[] | null;
}

const SIGNED_OUT = { user: null, team: null, role: null, aliases: [] as string[], members: null };

/** 'open' until initSession says otherwise: a page rendered without it (tests) behaves as before accounts. */
export const useSession = create<SessionState>(() => ({ status: 'open', apiUrl: '', notice: null, canRetry: false, ...SIGNED_OUT }));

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
  useSession.setState({ apiUrl, status: 'loading', canRetry: false });
  const kind = tokenKind();
  if (kind === 'user') {
    let me: Me | null;
    try {
      me = await fetchMe(apiUrl);
    } catch {
      // Unreachable or a 503 auth_unavailable: the token may still be good, so keep it.
      useSession.setState({ status: 'signedOut', canRetry: true, notice: "ClauseTrace can't be reached right now. Try again in a moment." });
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
