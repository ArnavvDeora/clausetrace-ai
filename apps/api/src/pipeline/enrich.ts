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
  tagMentions,
  type EntityExtractor,
  type LiveEntity,
  type Redaction,
} from '@clausetrace/nlp';
import { PLAYBOOKS, type MemoryKind, type PlaybookId } from '@clausetrace/playbooks';
import type { DocSource, Match, SearchRequest } from '../retrieval/search.js';
import { activeEntities, upsertEntities } from '../db/entities.js';
import type { EnrichmentPolicy } from './queue.js';
import type { TeamGlossary } from '../glossary/cache.js';

const SOURCES: Record<MemoryKind, DocSource[]> = {
  corpus: ['MINED_PUBLIC', 'SYNTHETIC', 'AUTHORED'],
  meeting: ['MEETING'],
  decision: ['DECISION'],
  document: ['DOCUMENT'],
};

/** The playbook names what a meeting may remember; this names where that lives. */
export function sourcesFor(kinds: readonly MemoryKind[]): DocSource[] {
  return kinds.flatMap((k) => SOURCES[k]);
}

type MeetingScope = { orgId: string; meetingType: PlaybookId };

export interface PreparedSegment {
  text: string;
  redactions: Redaction[];
}

export interface EnricherDeps {
  pool: Pool;
  meetingId: string;
  extractor: EntityExtractor;
  keyterms: string[];
  /**
   * This meeting's team glossary (spec §3), read per line: its sounds-like spellings are
   * repaired after the built-in aliases, and its accepted terms join the dictionary.
   * Absent, repair is exactly what it was.
   */
  teamGlossary?: () => TeamGlossary;
  search: (req: SearchRequest) => Promise<Match[]>;
  emit: (event: ServerEvent) => void;
  /**
   * Read per enrichment, because the type can change mid-meeting. Absent, retrieval
   * is unscoped and lifecycle suggestions always run — the behaviour before v2.
   */
  scope?: () => Promise<MeetingScope>;
  onError?: (err: unknown) => void;
  /** Defaults to a json line on stdout, which is what the latency report reads. */
  logStage?: (line: StageLine) => void;
}

export interface Enricher {
  prepare(text: string): PreparedSegment;
  /**
   * Takes a batch because the queue coalesces under load (§2.4). One segment is the
   * batch of length one, so level 0 is not a special case in the code.
   */
  enrich(
    segments: TranscriptSegmentEvent[],
    policy?: EnrichmentPolicy,
    nowMs?: number,
  ): Promise<void>;
}

export function createEnricher(deps: EnricherDeps): Enricher {
  const recent: Array<{ text: string; tsMs: number }> = [];
  /**
   * The words of recent lines by id, so a mention can be tagged with its part of
   * speech in the sentence it was said in — including a line from minutes ago that an
   * entity is mentioned on again. Bounded: an older line's mention goes untagged here
   * and is tagged by the snapshot instead.
   */
  const lines = new Map<string, string>();
  const LINES_KEPT = 2000;
  let counter = 0;
  let lastQueryAt: number | null = null;
  let lastTriggerAt: number | null = null;

  /** The socket contract wants a monotonic per-meeting seq on every event. */
  const nextSeq = (): string => `${Date.now()}-${counter++}`;

  async function runSearch(
    active: LiveEntity[],
    nowMs: number,
    scope: MeetingScope | undefined,
  ): Promise<Match[]> {
    return deps.search({
      situationText: situationText(recent, active, nowMs),
      entities: active.map((e) => ({ type: e.type, canonicalValue: e.canonicalValue })),
      limit: 5,
      ...(scope
        ? {
            scope: {
              orgId: scope.orgId,
              excludeMeetingId: deps.meetingId,
              sources: sourcesFor(PLAYBOOKS[scope.meetingType].memoryKinds),
            },
          }
        : {}),
    });
  }

  let teamRepairWarned = false;

  return {
    prepare(text) {
      // Redaction first (§6), then repair: repairing a secret would be pointless, and
      // the dictionary should never see one.
      const { clean, redactions } = redact(text);
      // A team's own terms and spellings are user input: whatever they do, the line is
      // still repaired with the built-in rules and the consumer carries on.
      try {
        const team = deps.teamGlossary?.();
        if (team !== undefined && (team.terms.length > 0 || team.rules.length > 0)) {
          return { text: repair(clean, [...team.terms, ...deps.keyterms], team.rules), redactions };
        }
      } catch (err) {
        if (!teamRepairWarned) {
          teamRepairWarned = true;
          console.error(JSON.stringify({ msg: 'team glossary repair failed', meetingId: deps.meetingId }), err);
        }
      }
      return { text: repair(clean, deps.keyterms), redactions };
    },

    async enrich(segments, policy = { retrieval: true }, nowMs = Date.now()) {
      // Interim segments are display-only: never persisted, never extracted.
      const final = segments.filter((s) => s.isFinal);
      if (final.length === 0) return;

      try {
        const scope = await deps.scope?.();
        // The lifecycle stepper is the incident playbook's; "rolling back" in a
        // planning meeting is a plan, not a state change.
        const suggests = scope === undefined || scope.meetingType === 'incident';

        for (const segment of final) {
          lines.set(segment.segmentId, segment.text);
          if (lines.size > LINES_KEPT) lines.delete(lines.keys().next().value!);
          recent.push({ text: segment.text, tsMs: Date.parse(segment.ts) });

          // Advisory only (§5.3, Appendix A). The commander sets the state; this says
          // what the room sounded like, with the phrase it heard, and nothing more.
          const suggestion = suggests ? suggestStateFromTranscript(segment.text) : null;
          if (suggestion) {
            deps.emit({
              type: 'state:suggested',
              meetingId: deps.meetingId,
              seq: nextSeq(),
              suggestedState: suggestion.state,
              rationale: suggestion.rationale,
            });
          }
        }

        const found = await timeStage(
          {
            stage: 'ner',
            meetingId: deps.meetingId,
            degradeLevel: deps.extractor.degraded ? 1 : 0,
            log: deps.logStage,
          },
          () =>
            deps.extractor.extract(
              final.map((s) => ({ segmentId: s.segmentId, text: s.text })),
            ),
        );
        const changed = await upsertEntities(deps.pool, deps.meetingId, found);

        for (const entity of changed) {
          deps.emit({
            type: 'entity:extracted',
            meetingId: deps.meetingId,
            seq: nextSeq(),
            entityId: `${entity.type}:${entity.canonicalValue}`,
            entityType: entity.type,
            value: entity.canonicalValue,
            confidence: entity.confidence,
            mentions: tagMentions(entity.mentions, (id) => lines.get(id)),
          });
        }

        const trigger = shouldQuery({
          newEntities: changed,
          msSinceLastQuery: lastQueryAt === null ? Number.MAX_SAFE_INTEGER : nowMs - lastQueryAt,
          msSinceLastTrigger:
            lastTriggerAt === null ? Number.MAX_SAFE_INTEGER : nowMs - lastTriggerAt,
        });
        if (!trigger) return;
        // Level 2: entities are already out; the historical query waits for the room
        // to stop talking rather than adding a round trip to a queue that is behind.
        if (!policy.retrieval) return;

        lastTriggerAt = nowMs;
        const active = await activeEntities(deps.pool, deps.meetingId);
        const matches = await timeStage(
          { stage: 'retrieval', meetingId: deps.meetingId, log: deps.logStage },
          () => runSearch(active, nowMs, scope),
        );
        lastQueryAt = nowMs;

        deps.emit({
          type: 'match:historical',
          meetingId: deps.meetingId,
          seq: nextSeq(),
          queryId: randomUUID(),
          matches: matches.map((m) => ({
            docId: m.docId,
            title: m.title,
            similarity: m.score,
            // A document's root_cause column holds its locator, which the card must not
            // label "Root cause"; the citation already names the section.
            rootCause: m.source === 'DOCUMENT' ? '' : m.rootCause,
            // A document has no resolution: what it says is the passage itself.
            resolution: m.source === 'DOCUMENT' ? m.context : m.resolution,
            // A day is the precision a person remembers a past meeting by.
            date: m.createdAt.slice(0, 10),
            signals: Object.entries(m.signals)
              .filter(([, v]) => v !== null)
              .map(([k]) => k),
            // Not hardcoded: a document written by a previous meeting comes back
            // labelled "Ours", which is the loop this product exists to close.
            source: m.source,
            meetingId: m.meetingId,
          })),
        });
      } catch (err: unknown) {
        // Enrichment sits on top of a transcript that is already persisted and on
        // screen. A failure here degrades context; it must not interrupt the call.
        if (deps.onError) deps.onError(err);
        else {
          console.error(
            JSON.stringify({ msg: 'enrichment failed', meetingId: deps.meetingId }),
            err,
          );
        }
      }
    },
  };
}
