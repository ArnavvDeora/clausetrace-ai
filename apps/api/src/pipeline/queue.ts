import {
  COALESCE_LIMIT,
  levelForDepth,
  type TranscriptSegmentEvent,
} from '@clausetrace/shared';

export interface EnrichmentPolicy {
  /** False at level 2: entities keep flowing, the historical query waits. */
  retrieval: boolean;
}

export interface EnrichmentQueue {
  enqueue(event: TranscriptSegmentEvent): void;
  depth(): number;
  level(): number;
  /** Resolves when the queue has drained — so tests await work, not a timer. */
  idle(): Promise<void>;
  stop(): Promise<void>;
}

export interface EnrichmentQueueDeps {
  enrich: (events: TranscriptSegmentEvent[], policy: EnrichmentPolicy) => Promise<void>;
  /** Called on a change of level, never per item. */
  onLevel?: (level: number) => void;
  onError?: (err: unknown) => void;
}

/**
 * Enrichment runs here rather than in the consume loop. Awaited inline, a 500 ms
 * extraction and a retrieval query behind it meant the *next* segment's transcript
 * waited on the previous segment's LLM call — §2.4's 400 ms transcript budget
 * breached by the slow path it was supposed to be independent of.
 *
 * Depth is the backpressure signal (§2.4). Under load, entity latency degrades and
 * no entity is dropped: the worker coalesces whatever is already waiting into one
 * extraction call, and above level 2 leaves retrieval until the room stops talking.
 */
export function startEnrichmentQueue(deps: EnrichmentQueueDeps): EnrichmentQueue {
  const pending: TranscriptSegmentEvent[] = [];
  let running = true;
  let level = 0;
  let working = false;
  let wake: (() => void) | null = null;
  const idleWaiters: Array<() => void> = [];

  function setLevel(next: number): void {
    if (next === level) return;
    level = next;
    deps.onLevel?.(next);
  }

  function releaseIdle(): void {
    while (idleWaiters.length > 0) idleWaiters.pop()?.();
  }

  const worker = (async () => {
    while (running) {
      if (pending.length === 0) {
        releaseIdle();
        await new Promise<void>((resolve) => {
          wake = resolve;
        });
        continue;
      }

      // Level is read before the drain, so a batch pulled out of a deep queue is
      // enriched under the policy that depth implies rather than the one left
      // behind after it.
      const batchLevel = level;
      const batch = pending.splice(0, COALESCE_LIMIT);
      working = true;

      try {
        await deps.enrich(batch, { retrieval: batchLevel < 2 });
      } catch (err: unknown) {
        // Enrichment sits on top of a transcript that is already on screen. One
        // failure degrades context; a worker that died would end it for the call.
        if (deps.onError) deps.onError(err);
        else console.error(JSON.stringify({ msg: 'enrichment batch failed' }), err);
      } finally {
        working = false;
        setLevel(levelForDepth(pending.length));
      }
    }
    releaseIdle();
  })();

  return {
    enqueue(event) {
      if (!running) return;
      pending.push(event);
      setLevel(levelForDepth(pending.length));
      const w = wake;
      wake = null;
      w?.();
    },

    depth() {
      return pending.length;
    },

    level() {
      return level;
    },

    idle() {
      if (pending.length === 0 && !working) return Promise.resolve();
      return new Promise<void>((resolve) => {
        idleWaiters.push(resolve);
      });
    },

    async stop() {
      running = false;
      const w = wake;
      wake = null;
      w?.();
      await worker;
    },
  };
}
