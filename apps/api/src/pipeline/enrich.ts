import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import {
  timeStage,
  type ServerEvent,
  type StageLine,
  type TranscriptSegmentEvent,
} from '@clausetrace/shared';
import {
  redact,
  repair,
  shouldQuery,
  situationText,
  suggestStateFromTranscript,
  type EntityExtractor,
  type LiveEntity,
  type Redaction,
} from '@clausetrace/nlp';
import type { Match, SearchRequest } from '../retrieval/search.js';
import { activeEntities, upsertEntities } from '../db/entities.js';

export interface PreparedSegment {
  text: string;
  redactions: Redaction[];
}

export interface EnricherDeps {
  pool: Pool;
  incidentId: string;
  extractor: EntityExtractor;
  keyterms: string[];
  search: (req: SearchRequest) => Promise<Match[]>;
  emit: (event: ServerEvent) => void;
  onError?: (err: unknown) => void;
  /** Defaults to a json line on stdout, which is what the latency report reads. */
  logStage?: (line: StageLine) => void;
}

export interface Enricher {
  prepare(text: string): PreparedSegment;
  enrich(segment: TranscriptSegmentEvent, nowMs?: number): Promise<void>;
}

export function createEnricher(deps: EnricherDeps): Enricher {
  const recent: Array<{ text: string; tsMs: number }> = [];
  let counter = 0;
  let healthAnnounced = false;
  let lastQueryAt: number | null = null;
  let lastTriggerAt: number | null = null;

  /** The socket contract wants a monotonic per-incident seq on every event. */
  const nextSeq = (): string => `${Date.now()}-${counter++}`;

  async function runSearch(active: LiveEntity[], nowMs: number): Promise<Match[]> {
    return deps.search({
      situationText: situationText(recent, active, nowMs),
      entities: active.map((e) => ({ type: e.type, canonicalValue: e.canonicalValue })),
      limit: 5,
    });
  }

  return {
    prepare(text) {
      // Redaction first (§6), then repair: repairing a secret would be pointless, and
      // the dictionary should never see one.
      const { clean, redactions } = redact(text);
      return { text: repair(clean, deps.keyterms), redactions };
    },

    async enrich(segment, nowMs = Date.now()) {
      // Interim segments are display-only: never persisted, never extracted.
      if (!segment.isFinal) return;

      try {
        if (!healthAnnounced && deps.extractor.degraded) {
          healthAnnounced = true;
          deps.emit({
            type: 'pipeline:health',
            incidentId: deps.incidentId,
            seq: nextSeq(),
            stage: 'ner',
            status: 'DEGRADED',
            degradeLevel: 1,
          });
        }

        recent.push({ text: segment.text, tsMs: Date.parse(segment.ts) });

        // Advisory only (§5.3, Appendix A). The commander sets the state; this says
        // what the room sounded like, with the phrase it heard, and nothing more.
        const suggestion = suggestStateFromTranscript(segment.text);
        if (suggestion) {
          deps.emit({
            type: 'state:suggested',
            incidentId: deps.incidentId,
            seq: nextSeq(),
            suggestedState: suggestion.state,
            rationale: suggestion.rationale,
          });
        }

        const found = await timeStage(
          {
            stage: 'ner',
            incidentId: deps.incidentId,
            degradeLevel: deps.extractor.degraded ? 1 : 0,
            log: deps.logStage,
          },
          () => deps.extractor.extract([{ segmentId: segment.segmentId, text: segment.text }]),
        );
        const changed = await upsertEntities(deps.pool, deps.incidentId, found);

        for (const entity of changed) {
          deps.emit({
            type: 'entity:extracted',
            incidentId: deps.incidentId,
            seq: nextSeq(),
            entityId: `${entity.type}:${entity.canonicalValue}`,
            entityType: entity.type,
            value: entity.canonicalValue,
            confidence: entity.confidence,
            mentions: entity.mentions,
          });
        }

        const trigger = shouldQuery({
          newEntities: changed,
          msSinceLastQuery: lastQueryAt === null ? Number.MAX_SAFE_INTEGER : nowMs - lastQueryAt,
          msSinceLastTrigger:
            lastTriggerAt === null ? Number.MAX_SAFE_INTEGER : nowMs - lastTriggerAt,
        });
        if (!trigger) return;

        lastTriggerAt = nowMs;
        const active = await activeEntities(deps.pool, deps.incidentId);
        const matches = await timeStage(
          { stage: 'retrieval', incidentId: deps.incidentId, log: deps.logStage },
          () => runSearch(active, nowMs),
        );
        lastQueryAt = nowMs;

        deps.emit({
          type: 'match:historical',
          incidentId: deps.incidentId,
          seq: nextSeq(),
          queryId: randomUUID(),
          matches: matches.map((m) => ({
            docId: m.docId,
            title: m.title,
            similarity: m.score,
            rootCause: '',
            resolution: m.resolution,
            date: '',
            signals: Object.entries(m.signals)
              .filter(([, v]) => v !== null)
              .map(([k]) => k),
            source: 'MINED_PUBLIC' as const,
          })),
        });
      } catch (err: unknown) {
        // Enrichment sits on top of a transcript that is already persisted and on
        // screen. A failure here degrades context; it must not interrupt the call.
        if (deps.onError) deps.onError(err);
        else {
          console.error(
            JSON.stringify({ msg: 'enrichment failed', incidentId: deps.incidentId }),
            err,
          );
        }
      }
    },
  };
}
