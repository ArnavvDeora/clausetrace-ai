import type { Pool } from 'pg';
import type { TranscriptSegmentEvent } from '@clausetrace/shared';
import { TranscriptSegmentEventSchema } from '@clausetrace/shared';
import { ackEntry, consumeGroup, ensureGroup, type RedisClient } from '@clausetrace/bus';
import { insertSegment } from '../db/segments.js';

export interface ConsumerDeps {
  redis: RedisClient;
  pool: Pool;
  incidentId: string;
  group: string;
  consumer: string;
  onEvent: (event: TranscriptSegmentEvent) => void;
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

      // Interim segments are display-only: never persisted.
      if (segment.isFinal) {
        await insertSegment(deps.pool, {
          incidentId: segment.incidentId,
          externalId: segment.externalId,
          speaker: segment.speaker,
          text: segment.text,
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
        text: segment.text,
        isFinal: segment.isFinal,
        ts: segment.ts,
      });

      deps.onEvent(event);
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
