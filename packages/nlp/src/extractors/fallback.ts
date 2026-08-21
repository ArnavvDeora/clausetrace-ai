import type { LiveEntity } from '../normalizer.js';
import type { EntityExtractor, PipelineSegment } from './port.js';

export interface FallbackOptions {
  primary: EntityExtractor;
  fallback: EntityExtractor;
  /** Consecutive failures before the handover becomes permanent. */
  failuresBeforeFallback?: number;
  /** Called once, when the fallback takes over, with the failure that caused it. */
  onFallback?: (err: unknown) => void;
}

const DEFAULT_THRESHOLD = 3;

/**
 * §5.4 level 3. A provider that fails must degrade to regex, not to silence: an
 * empty entity list is indistinguishable from a segment that genuinely contained
 * nothing, so a provider outage would otherwise show up as the room quietly getting
 * no entities and nobody being told.
 *
 * The handover is permanent for the incident. A provider that failed three times in
 * a row will fail the fourth, and flapping between extractors mid-incident would
 * extract the same phrase differently either side of a retry while the status pill
 * flickered. A new incident builds a new extractor, because the outage may have
 * passed and each incident is a fresh decision.
 */
export function withFallback(opts: FallbackOptions): EntityExtractor {
  const threshold = opts.failuresBeforeFallback ?? DEFAULT_THRESHOLD;
  let consecutiveFailures = 0;
  let handedOver = false;

  return {
    get name(): string {
      return handedOver ? opts.fallback.name : opts.primary.name;
    },

    get degraded(): boolean {
      return handedOver ? opts.fallback.degraded : opts.primary.degraded;
    },

    async extract(segments: PipelineSegment[]): Promise<LiveEntity[]> {
      if (handedOver) return opts.fallback.extract(segments);

      try {
        const found = await opts.primary.extract(segments);
        consecutiveFailures = 0;
        return found;
      } catch (err: unknown) {
        consecutiveFailures += 1;
        if (consecutiveFailures >= threshold) {
          handedOver = true;
          opts.onFallback?.(err);
        }
        // The batch still gets extracted, by whatever is left standing.
        return opts.fallback.extract(segments);
      }
    },
  };
}
