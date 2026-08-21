/**
 * §5.4. The api and the ingest worker both report a `degradeLevel`, so the numbers
 * live here rather than in either of them.
 */

/** Depth above which the worker coalesces waiting segments into one call. */
const COALESCE_DEPTH = 10;
/** Depth above which retrieval is suspended; entities keep flowing. */
const SUSPEND_RETRIEVAL_DEPTH = 30;

/**
 * One batch should be able to clear the backlog that triggered coalescing, so the
 * limit matches the threshold. A smaller one would leave the queue above the
 * threshold after every drain and the system would never climb back down.
 */
export const COALESCE_LIMIT = COALESCE_DEPTH;

/**
 * Levels 0–2 are load. Level 3 is the extractor having failed and is not derivable
 * from depth — the caller sets it — and level 4 is ASR having stopped, which the
 * ingest worker owns.
 */
export function levelForDepth(depth: number): 0 | 1 | 2 {
  if (depth > SUSPEND_RETRIEVAL_DEPTH) return 2;
  if (depth > COALESCE_DEPTH) return 1;
  return 0;
}

export function statusForLevel(level: number): 'OK' | 'DEGRADED' | 'DOWN' {
  if (level <= 0) return 'OK';
  return level >= 4 ? 'DOWN' : 'DEGRADED';
}
