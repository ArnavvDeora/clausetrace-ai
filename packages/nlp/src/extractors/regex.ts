import { extractEntities } from '@clausetrace/extract';
import { normalise, type LiveEntity } from '../normalizer.js';
import type { EntityExtractor, PipelineSegment } from './port.js';

/**
 * The live default. It cannot infer an entity the words do not contain, but it costs
 * nothing, never rate-limits, and meets the latency budget — which the LLM extractor
 * cannot do on a free tier.
 */
export class RegexEntityExtractor implements EntityExtractor {
  readonly name = 'regex';
  readonly degraded = true;

  async extract(segments: PipelineSegment[]): Promise<LiveEntity[]> {
    const found: LiveEntity[] = [];

    for (const segment of segments) {
      for (const entity of extractEntities(segment.text)) {
        found.push({
          type: entity.type,
          canonicalValue: entity.canonicalValue,
          rawValue: entity.rawValue,
          confidence: 1,
          mentions: [{ segmentId: segment.segmentId, charStart: entity.start, charEnd: entity.end }],
        });
      }
    }

    return normalise(found);
  }
}
