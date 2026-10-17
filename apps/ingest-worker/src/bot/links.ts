/**
 * Dashboard links the bot posts. Each carries a viewer token in the fragment: the
 * browser keeps it, and no server (Caddy, the api, a proxy) ever sees it in a URL it
 * logs. Whoever can read the team's channel can open the team's dashboard.
 */
export interface ViewerToken {
  token: string;
  expiresAt: string;
}

export interface LinkerOptions {
  webUrl: string;
  /** Null when no token can be had: auth is off, or the api is unreachable. */
  mint: () => Promise<ViewerToken | null>;
  now?: () => number;
}

/** A link posted today should still open next week, so the token is renewed early. */
const RENEW_BEFORE_MS = 7 * 86_400_000;

export function createLinker(opts: LinkerOptions): (meetingId: string | null) => Promise<string> {
  const now = opts.now ?? Date.now;
  let cached: ViewerToken | null = null;

  async function token(): Promise<string | null> {
    if (cached === null || Date.parse(cached.expiresAt) - now() < RENEW_BEFORE_MS) {
      cached = await opts.mint().catch(() => null);
    }
    return cached?.token ?? null;
  }

  return async (meetingId) => {
    const base = `${opts.webUrl}/${meetingId === null ? '' : `?meeting=${meetingId}`}`;
    const t = await token();
    return t === null ? base : `${base}#t=${t}`;
  };
}
