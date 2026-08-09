import type { AudioSource, AudioTranscriber } from '@clausetrace/shared';
import { publishSegment, type RedisClient } from '@clausetrace/bus';

export interface IngestDeps {
  source: AudioSource;
  transcriber: AudioTranscriber;
  redis: RedisClient;
  incidentId: string;
}

export async function runIngest(deps: IngestDeps): Promise<number> {
  const chunks = deps.source.subscribe(deps.incidentId);
  let published = 0;

  for await (const segment of deps.transcriber.stream(chunks)) {
    await publishSegment(deps.redis, segment);
    published++;
  }
  return published;
}
