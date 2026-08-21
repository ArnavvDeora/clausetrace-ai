import type { LiveEntity } from '../normalizer.js';

export interface PipelineSegment {
  /** The ASR external id — the same id the browser stores segments under. */
  segmentId: string;
  text: string;
}

export interface EntityExtractor {
  readonly name: string;
  /**
   * True when this extractor is the fallback rather than the intended one. The
   * pipeline turns it into a pipeline:health event, so the operator is told that
   * results are reduced rather than left to assume they are complete.
   */
  readonly degraded: boolean;
  extract(segments: PipelineSegment[]): Promise<LiveEntity[]>;
}
