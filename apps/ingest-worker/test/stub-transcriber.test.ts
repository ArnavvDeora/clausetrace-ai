import { describe, it, expect } from 'vitest';
import { BYTES_PER_MS, type PcmChunk, type TranscriptSegment } from '@clausetrace/shared';
import { StubTranscriber, type ScriptedLine } from '../src/transcribers/stub.js';

const incidentId = '3f8a1c2e-0000-4000-8000-00000000000d';

/** Yields `count` chunks of 20 ms each — i.e. `count * 20` ms of audio. */
async function* chunks(count: number): AsyncIterable<PcmChunk> {
  for (let i = 0; i < count; i++) {
    yield {
      incidentId,
      speaker: 'Priya',
      pcm: new Uint8Array(20 * BYTES_PER_MS),
      ts: '2026-08-09T14:32:10.000Z',
    };
  }
}

async function take<T>(it: AsyncIterable<T>, n: number): Promise<T[]> {
  const out: T[] = [];
  for await (const v of it) {
    out.push(v);
    if (out.length === n) break;
  }
  return out;
}

async function collect<T>(it: AsyncIterable<T>): Promise<T[]> {
  const out: T[] = [];
  for await (const v of it) out.push(v);
  return out;
}

const script: ScriptedLine[] = [
  { atMs: 100, externalId: 'l1', speaker: 'Priya', text: 'checkout is down', isFinal: false },
  {
    atMs: 200,
    externalId: 'l1',
    speaker: 'Priya',
    text: 'checkout is down, ERR_5011',
    isFinal: true,
  },
  { atMs: 5000, externalId: 'l2', speaker: 'Dev', text: 'after the 14:10 deploy', isFinal: true },
];

describe('StubTranscriber', () => {
  it('emits interim before final for the same externalId', async () => {
    const out: TranscriptSegment[] = await take(new StubTranscriber(script).stream(chunks(15)), 2);
    expect(out[0]!.isFinal).toBe(false);
    expect(out[1]!.isFinal).toBe(true);
    expect(out[0]!.externalId).toBe(out[1]!.externalId);
  });

  it('emits lines in scripted order when the audio outlasts the script', async () => {
    // 300 chunks * 20ms = 6000ms of audio; every line's atMs elapses naturally.
    const out = await collect(new StubTranscriber(script).stream(chunks(300)));
    expect(out.map((s) => s.externalId)).toEqual(['l1', 'l1', 'l2']);
  });

  it('flushes remaining lines when the audio ends before the script does', async () => {
    // 15 chunks = 300ms of audio, but l2 is scripted at 5000ms.
    // It must still be emitted — a line is never lost because the recording was short.
    const out = await collect(new StubTranscriber(script).stream(chunks(15)));
    expect(out.map((s) => s.externalId)).toEqual(['l1', 'l1', 'l2']);
  });

  it('stamps the incident id from the incoming chunks', async () => {
    const out = await take(new StubTranscriber(script).stream(chunks(15)), 1);
    expect(out[0]!.incidentId).toBe(incidentId);
  });
});
