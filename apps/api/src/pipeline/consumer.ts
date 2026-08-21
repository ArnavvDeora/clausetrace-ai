import type { Pool } from 'pg';
import type { TranscriptSegmentEvent } from '@clausetrace/shared';
import { TranscriptSegmentEventSchema } from '@clausetrace/shared';
import { ackEntry, consumeGroup, ensureGroup, type RedisClient } from '@clausetrace/bus';
import type { Redaction } from '@clausetrace/nlp';
import { insertSegment } from '../db/segments.js';

export interface ConsumerDeps {
  redis: RedisClient;
  pool: Pool;
  incidentId: string;
  group: string;
  consumer: string;
  onEvent: (event: TranscriptSegmentEvent) => void;
  /** Redaction and ASR repair. Runs before persistence and before the socket (§6). */
  prepare?: (text: string) => { text: string; redactions: Redaction[] };
  /**
   * Hands the segment to enrichment. The consumer does not wait: awaited inline, one
   * slow extraction held up every following segment's transcript (§2.4). Whatever is
   * behind this owns its own queue, its own errors and its own backpressure.
   */
  enrich?: (event: TranscriptSegmentEvent) => void | Promise<void>;
  /** Records that a secret was removed. Kind and count only, never the value. */
  onRedactions?: (incidentId: string, redactions: Redaction[]) => Promise<void>;
  /** Called if the consume loop dies. Defaults to logging — never silent. */
  onError?: (err: unknown) => void;
}

export interface ConsumerHandle {
  stop(): void;
  done: Promise<void>;
}

export function startConsumer(deps: ConsumerDeps): ConsumerHandle {
  let running = true;

  const done = (async () => {
    await ensureGroup(deps.redis, deps.incidentId, deps.group);

    for await (const entry of consumeGroup(
      deps.redis,
      deps.incidentId,
      deps.group,
      deps.consumer,
      200,
      () => running,
    )) {
      const { seq, segment } = entry;

      // Redaction runs before anything else sees the text — Postgres, the socket, or
      // Groq downstream (§6). Everything below therefore reads the redacted string,
      // which is also what every entity offset will index into.
      const prepared = deps.prepare?.(segment.text);
      const text = prepared?.text ?? segment.text;

      if (prepared !== undefined && prepared.redactions.length > 0) {
        await deps.onRedactions?.(segment.incidentId, prepared.redactions);
      }

      // Interim segments are display-only: never persisted.
      if (segment.isFinal) {
        await insertSegment(deps.pool, {
          incidentId: segment.incidentId,
          externalId: segment.externalId,
          speaker: segment.speaker,
          text,
          isFinal: true,
          ts: segment.ts,
          seq,
        });
      }

      const event = TranscriptSegmentEventSchema.parse({
        type: 'transcript:segment',
        incidentId: segment.incidentId,
        seq,
        segmentId: segment.externalId,
        speaker: segment.speaker,
        text,
        isFinal: segment.isFinal,
        ts: segment.ts,
      });

      deps.onEvent(event);

      // After the broadcast, and never awaited: the transcript is what the room is
      // watching, and extraction must not sit in front of the *next* segment either.
      const handoff: unknown = deps.enrich?.(event);
      if (handoff instanceof Promise) {
        handoff.catch((err: unknown) => {
          if (deps.onError) deps.onError(err);
          else console.error(JSON.stringify({ msg: 'enrichment failed', incidentId: deps.incidentId }), err);
        });
      }

      // Acked once the segment is persisted and broadcast. Enrichment is derived
      // from a row that is already durable, so redelivering it would add nothing.
      await ackEntry(deps.redis, deps.incidentId, deps.group, seq);
    }

    await deps.redis.quit();
  })().catch((err: unknown) => {
    // A rejection here would otherwise vanish into an unobserved promise and
    // present as "the consumer silently stopped receiving events".
    if (deps.onError) deps.onError(err);
    else console.error(JSON.stringify({ msg: 'consumer failed', incidentId: deps.incidentId }), err);
  });

  return {
    stop() {
      running = false;
    },
    done,
  };
}
