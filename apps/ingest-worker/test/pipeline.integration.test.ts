import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createRedis, streamKey, readRange, type RedisClient } from '@clausetrace/bus';
import { WavReplaySource } from '../src/sources/wav-replay.js';
import { StubTranscriber } from '../src/transcribers/stub.js';
import { runIngest } from '../src/pipeline.js';
import { buildWav } from './helpers/wav.js';

const wavPath = join(tmpdir(), 'clausetrace-pipeline.wav');
const incidentId = '3f8a1c2e-0000-4000-8000-00000000000e';
let redis: RedisClient;

beforeAll(async () => {
  await writeFile(wavPath, buildWav(2000)); // 2s of audio
  redis = createRedis();
  await redis.del(streamKey(incidentId));
});

afterAll(async () => {
  await rm(wavPath, { force: true });
  await redis.quit();
});

describe('runIngest', () => {
  it('publishes every scripted segment to the incident stream in order', async () => {
    const published = await runIngest({
      source: new WavReplaySource({ filePath: wavPath, speaker: 'Priya', realtime: false }),
      transcriber: new StubTranscriber([
        { atMs: 100, externalId: 'p1', speaker: 'Priya', text: 'checkout is down', isFinal: true },
        { atMs: 1000, externalId: 'p2', speaker: 'Dev', text: 'after the deploy', isFinal: true },
      ]),
      redis,
      incidentId,
    });

    expect(published).toBe(2);

    const entries = await readRange(redis, incidentId, null, 100);
    expect(entries.map((e) => e.segment.externalId)).toEqual(['p1', 'p2']);
    expect(entries.every((e) => /^\d+-\d+$/.test(e.seq))).toBe(true);
  });
});
