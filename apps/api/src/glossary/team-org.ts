/** How long a failed team lookup waits before a later line tries again. */
export const TEAM_LOOKUP_RETRY_MS = 5_000;

/**
 * A meeting's team, found once and then remembered. A lookup that fails (or finds no
 * meeting) is retried lazily from a later `get()`, at most once per `retryMs`, so one
 * database blip does not leave the whole meeting without its team's glossary.
 */
export function createTeamOrgResolver(deps: {
  lookup: () => Promise<string | null>;
  onFound?: (orgId: string) => void;
  onError?: (err: unknown) => void;
  retryMs?: number;
  now?: () => number;
}): { get(): string | null } {
  const retryMs = deps.retryMs ?? TEAM_LOOKUP_RETRY_MS;
  const now = deps.now ?? Date.now;
  let org: string | null = null;
  let inFlight = false;
  let lastAttempt = Number.NEGATIVE_INFINITY;

  function attempt(): void {
    inFlight = true;
    lastAttempt = now();
    void deps
      .lookup()
      .then((found) => {
        if (found === null) return;
        org = found;
        deps.onFound?.(found);
      })
      .catch((err: unknown) => deps.onError?.(err))
      .finally(() => {
        inFlight = false;
      });
  }

  attempt();
  return {
    get() {
      if (org === null && !inFlight && now() - lastAttempt >= retryMs) attempt();
      return org;
    },
  };
}
