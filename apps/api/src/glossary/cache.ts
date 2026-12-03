import { capKeyterms, compileSoundsLike, type AliasRule } from '@clausetrace/nlp';

/** What one team's meetings repair with: accepted terms and their sounds-like rules. */
export interface TeamGlossary {
  terms: string[];
  rules: AliasRule[];
}
export const EMPTY_GLOSSARY: TeamGlossary = { terms: [], rules: [] };
/** A safety net only: every edit refreshes the team at once. */
export const GLOSSARY_TTL_MS = 60_000;
/** Repair rules come from every accepted term, not only the 50 sent as keyterms. */
export const RULES_CAP = 500;
/** After a failed load a team is not reloaded for this long, so an outage is not retried per line. */
export const FAILURE_BACKOFF_MS = 10_000;

export interface GlossaryCache {
  /** Synchronous, for the per-line repair: the last loaded glossary; a stale one reloads in the background. */
  get(orgId: string): TeamGlossary;
  /** Reloads now: when a meeting's consumer starts, and after every glossary edit. */
  refresh(orgId: string): Promise<TeamGlossary>;
}

export function createGlossaryCache(deps: {
  load: (orgId: string) => Promise<Array<{ term: string; soundsLike: string[] }>>;
  ttlMs?: number;
  now?: () => number;
  onError?: (err: unknown) => void;
}): GlossaryCache {
  const ttl = deps.ttlMs ?? GLOSSARY_TTL_MS;
  const now = deps.now ?? Date.now;
  const entries = new Map<string, { value: TeamGlossary; at: number }>();
  /** The latest load started per team: an older load finishing later is not stored. */
  const generation = new Map<string, number>();
  const background = new Set<string>();
  const failedAt = new Map<string, number>();

  async function refresh(orgId: string): Promise<TeamGlossary> {
    const gen = (generation.get(orgId) ?? 0) + 1;
    generation.set(orgId, gen);
    let rows: Array<{ term: string; soundsLike: string[] }>;
    try {
      rows = await deps.load(orgId);
    } catch (err) {
      failedAt.set(orgId, now());
      throw err;
    }
    failedAt.delete(orgId);
    // The fuzzy dictionary is what the ASR is boosted with: the same top terms (rows are
    // by uses) the worker sends, while every accepted term keeps its spelling rules.
    const value: TeamGlossary = { terms: capKeyterms(rows.map((r) => r.term)), rules: compileSoundsLike(rows) };
    if (generation.get(orgId) === gen) entries.set(orgId, { value, at: now() });
    return value;
  }

  return {
    get(orgId) {
      const entry = entries.get(orgId);
      const failed = failedAt.get(orgId);
      const backingOff = failed !== undefined && now() - failed < FAILURE_BACKOFF_MS;
      if ((entry === undefined || now() - entry.at > ttl) && !background.has(orgId) && !backingOff) {
        background.add(orgId);
        void refresh(orgId)
          .catch((err: unknown) => deps.onError?.(err))
          .finally(() => background.delete(orgId));
      }
      return entry?.value ?? EMPTY_GLOSSARY;
    },
    refresh,
  };
}
