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
  let lastSweep = 0;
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
      // Bounded memory under a spray of distinct keys: drop keys whose window has passed, at most once a window.
      if (hits.size > 10_000 && t - lastSweep >= opts.windowMs) {
        lastSweep = t;
        for (const [k, at] of hits) if (at.every((x) => t - x >= opts.windowMs)) hits.delete(k);
      }
      return true;
    },
  };
}
