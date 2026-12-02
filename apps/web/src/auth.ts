/**
 * The dashboard's session token: an account's, from signing in, or — while the api
 * still allows them — a legacy link's (`…/#t=<viewer token>`). A link token rides in
 * the fragment so no server logs it, and is wiped from the address bar so a screenshot
 * or a copied URL does not leak it. In development there is no token and the api asks
 * for none.
 */
const KEY = 'clausetrace.token';

/** Dispatched on window when the api refuses the token: the link has expired. */
export const UNAUTHORISED = 'clausetrace:unauthorised';

let token: string | null = null;

export function captureToken(): void {
  const fromLink = new URLSearchParams(window.location.hash.slice(1)).get('t');
  if (fromLink) {
    // A signed-in account outranks a legacy link: following one must not replace the
    // session. The fragment is scrubbed either way, and the account can still sign out.
    let stored: string | null = null;
    try {
      stored = localStorage.getItem(KEY);
    } catch {
      stored = token;
    }
    if (stored !== null && kindOf(stored) === 'user') {
      token = stored;
      window.history.replaceState(null, '', window.location.pathname + window.location.search);
      return;
    }
    token = fromLink;
    try {
      localStorage.setItem(KEY, fromLink);
    } catch {
      // A private window: signed in for this tab only.
    }
    window.history.replaceState(null, '', window.location.pathname + window.location.search);
    return;
  }
  try {
    token = localStorage.getItem(KEY);
  } catch {
    token = null;
  }
}

export function authToken(): string | null {
  return token;
}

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
  return kindOf(token);
}

function kindOf(raw: string | null): 'user' | 'link' | null {
  const payload = raw?.split('.')[1];
  if (!payload) return null;
  try {
    const claims = JSON.parse(atob(payload.replace(/-/g, '+').replace(/_/g, '/'))) as { kind?: unknown };
    return claims.kind === 'user' ? 'user' : 'link';
  } catch {
    return null;
  }
}

/** The team the token is for. Read, not trusted: the api checks the signature. */
export function orgFromToken(): string | null {
  const payload = token?.split('.')[1];
  if (!payload) return null;
  try {
    const json = atob(payload.replace(/-/g, '+').replace(/_/g, '/'));
    const org = (JSON.parse(json) as { org?: unknown }).org;
    return typeof org === 'string' ? org : null;
  } catch {
    return null;
  }
}

export function announceUnauthorised(): void {
  window.dispatchEvent(new Event(UNAUTHORISED));
}

/** fetch, with the token attached and a refusal announced. */
export async function apiFetch(url: string, init: RequestInit = {}): Promise<Response> {
  const headers: Record<string, string> = {
    ...(init.headers as Record<string, string> | undefined),
    ...(token ? { authorization: `Bearer ${token}` } : {}),
  };
  const res = await fetch(url, { ...init, headers });
  if (res.status === 401) announceUnauthorised();
  return res;
}
