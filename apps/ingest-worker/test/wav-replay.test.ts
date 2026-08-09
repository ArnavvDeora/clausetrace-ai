import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { BYTES_PER_MS } from '@clausetrace/shared';
import { WavReplaySource } from '../src/sources/wav-replay.js';
import { buildWav } from './helpers/wav.js';

const wavPath = join(tmpdir(), 'clausetrace-test-1s.wav');
const incidentId = '3f8a1c2e-0000-4000-8000-00000000000c';

beforeAll(async () => {
  await writeFile(wavPath, buildWav(1000));
});
afterAll(async () => {
  await rm(wavPath, { force: true });
});

async function collect(src: WavReplaySource) {
  const out = [];
  for await (const chunk of src.subscribe(incidentId)) out.push(chunk);
  return out;
}

describe('WavReplaySource', () => {
  it('emits one chunk per chunkMs of audio', async () => {
    const chunks = await collect(
      new WavReplaySource({ filePath: wavPath, speaker: 'Priya', chunkMs: 20, realtime: false }),
    );
    expect(chunks).toHaveLength(50); // 1000ms / 20ms
  });

  it('emits chunks of the correct byte length', async () => {
    const chunks = await collect(
      new WavReplaySource({ filePath: wavPath, speaker: 'Priya', chunkMs: 20, realtime: false }),
    );
    expect(chunks[0]!.pcm.byteLength).toBe(20 * BYTES_PER_MS); // 640
  });

  it('stamps every chunk with the incident id and speaker', async () => {
    const chunks = await collect(
      new WavReplaySource({ filePath: wavPath, speaker: 'Priya', chunkMs: 20, realtime: false }),
    );
    expect(chunks[0]!.incidentId).toBe(incidentId);
    expect(chunks[0]!.speaker).toBe('Priya');
    expect(() => new Date(chunks[0]!.ts).toISOString()).not.toThrow();
  });

  it('rejects a file that is not 16 kHz mono 16-bit', async () => {
    const bad = join(tmpdir(), 'clausetrace-test-bad.wav');
    const buf = buildWav(100);
    buf.writeUInt32LE(44_100, 24); // wrong sample rate
    await writeFile(bad, buf);
    const src = new WavReplaySource({ filePath: bad, speaker: null, realtime: false });
    await expect(collect(src)).rejects.toThrow(/16000 Hz/);
    await rm(bad, { force: true });
  });
});
