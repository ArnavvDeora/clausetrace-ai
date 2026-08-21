import type { AudioSource, AudioTranscriber } from '@clausetrace/shared';
import { publishSegment, type RedisClient } from '@clausetrace/bus';

export interface IngestDeps {
  source: AudioSource;
  transcriber: AudioTranscriber;
  redis: RedisClient;
  incidentId: string;
  /**
   * Called when transcription stops (§5.4 level 4). A transcript that simply ends
   * looks identical to a room that went quiet, and only this process knows which it
   * was — so the room is told rather than left to guess.
   */
  onAsrHealth?: (report: {
    incidentId: string;
    status: 'OK' | 'DOWN';
    reason: string | null;
  }) => Promise<void>;
}

export async function runIngest(deps: IngestDeps): Promise<number> {
  const chunks = deps.source.subscribe(deps.incidentId);
  let published = 0;

  try {
    for await (const segment of deps.transcriber.stream(chunks)) {
      await publishSegment(deps.redis, segment);
      published++;
    }
  } catch (err: unknown) {
    // Reported, then rethrown: the caller must not be told the ingest succeeded, and
    // the room must not be left watching a transcript that has quietly stopped.
    await deps
      .onAsrHealth?.({
        incidentId: deps.incidentId,
        status: 'DOWN',
        reason: err instanceof Error ? err.message : String(err),
      })
      .catch(() => undefined);
    throw err;
  }

  return published;
}
