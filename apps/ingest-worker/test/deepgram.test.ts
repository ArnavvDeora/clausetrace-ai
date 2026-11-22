import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import {
  AsyncQueue,
  BYTES_PER_MS,
  type PcmChunk,
  type TranscriptSegment,
} from '@clausetrace/shared';
import { DeepgramTranscriber } from '../src/transcribers/deepgram.js';
import { startFakeDeepgram, type FakeDeepgram } from './fakes/deepgram-server.js';

const meetingId = '3f8a1c2e-0000-4000-8000-000000000020';
let fake: FakeDeepgram;

beforeEach(async () => {
  fake = await startFakeDeepgram();
});
afterEach(async () => {
  await fake.close();
});

const chunk = (speaker: string | null): PcmChunk => ({
  meetingId,
  speaker,
  pcm: new Uint8Array(20 * BYTES_PER_MS),
  ts: '2026-08-10T10:00:00.000Z',
});

function transcriber(keyterms: string[] = []) {
  return new DeepgramTranscriber({ apiKey: 'test-key', baseUrl: fake.url, keyterms });
}

/** Collects up to `n` segments, then stops. */
async function take(it: AsyncIterable<TranscriptSegment>, n: number): Promise<TranscriptSegment[]> {
  const out: TranscriptSegment[] = [];
  for await (const s of it) {
    out.push(s);
    if (out.length === n) break;
  }
  return out;
}

/** Waits until the fake reports at least `n` open sockets. */
async function untilSockets(n: number, ms = 3000): Promise<void> {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (fake.sockets >= n) return;
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error(`timed out waiting for ${n} socket(s), saw ${fake.sockets}`);
}

describe('DeepgramTranscriber', () => {
  it('opens one connection per distinct speaker', async () => {
    const input = new AsyncQueue<PcmChunk>();
    const collected = take(transcriber().stream(input), 1);

    input.push(chunk('Priya'));
    input.push(chunk('Dev'));
    input.push(chunk('Priya'));
    await untilSockets(2);
    expect(fake.sockets).toBe(2);

    fake.emitTranscript({ transcript: 'hello', isFinal: true });
    await collected;
    input.close();
  });

  it('sends the api key as an Authorization Token header', async () => {
    const input = new AsyncQueue<PcmChunk>();
    const collected = take(transcriber().stream(input), 1);
    input.push(chunk('Priya'));
    await untilSockets(1);
    expect(fake.lastAuthHeader()).toBe('Token test-key');
    fake.emitTranscript({ transcript: 'x', isFinal: true });
    await collected;
    input.close();
  });

  it('asks for nothing language-specific by default, so English stays as it was', async () => {
    const input = new AsyncQueue<PcmChunk>();
    const collected = take(transcriber().stream(input), 1);
    input.push(chunk('Priya'));
    await untilSockets(1);

    const q = fake.lastQuery();
    expect(q.get('model')).toBe('nova-3');
    expect(q.has('language')).toBe(false);
    expect(q.has('language_hint')).toBe(false);
    expect(q.has('endpointing')).toBe(false);

    fake.emitTranscript({ transcript: 'x', isFinal: true });
    await collected;
    input.close();
  });

  it('asks for code-switching with language hints when the language is multi (Hinglish)', async () => {
    const input = new AsyncQueue<PcmChunk>();
    const t = new DeepgramTranscriber({
      apiKey: 'test-key',
      baseUrl: fake.url,
      keyterms: ['kubectl'],
      language: 'multi',
      languageHints: ['hi', 'en'],
    });
    const collected = take(t.stream(input), 1);
    input.push(chunk('Priya'));
    await untilSockets(1);

    const q = fake.lastQuery();
    expect(q.get('language')).toBe('multi');
    expect(q.getAll('language_hint')).toEqual(['hi', 'en']);
    // Deepgram's guidance for code-switching: end an utterance after a short pause.
    expect(q.get('endpointing')).toBe('100');
    expect(q.getAll('keyterm')).toContain('kubectl');

    fake.emitTranscript({ transcript: 'हम log retention 90 days रखेंगे', isFinal: true });
    const [segment] = await collected;
    expect(segment!.text).toBe('हम log retention 90 days रखेंगे');
    input.close();
  });

  it('requests 16 kHz linear16 mono and passes keyterms', async () => {
    const input = new AsyncQueue<PcmChunk>();
    const collected = take(transcriber(['kubectl']).stream(input), 1);
    input.push(chunk('Priya'));
    await untilSockets(1);

    const q = fake.lastQuery();
    expect(q.get('encoding')).toBe('linear16');
    expect(q.get('sample_rate')).toBe('16000');
    expect(q.get('channels')).toBe('1');
    expect(q.getAll('keyterm')).toContain('kubectl');

    fake.emitTranscript({ transcript: 'x', isFinal: true });
    await collected;
    input.close();
  });

  it('forwards audio bytes to the socket', async () => {
    const input = new AsyncQueue<PcmChunk>();
    const collected = take(transcriber().stream(input), 1);
    input.push(chunk('Priya'));
    input.push(chunk('Priya'));
    await untilSockets(1);
    await new Promise((r) => setTimeout(r, 200));
    expect(fake.receivedBytes()).toBe(2 * 20 * BYTES_PER_MS);
    fake.emitTranscript({ transcript: 'x', isFinal: true });
    await collected;
    input.close();
  });

  it('emits interim then final with the SAME externalId', async () => {
    const input = new AsyncQueue<PcmChunk>();
    const collected = take(transcriber().stream(input), 2);
    input.push(chunk('Priya'));
    await untilSockets(1);

    fake.emitTranscript({ transcript: 'checkout is', isFinal: false });
    fake.emitTranscript({ transcript: 'checkout is down', isFinal: true, speechFinal: true });

    const segs = await collected;
    expect(segs[0]!.isFinal).toBe(false);
    expect(segs[1]!.isFinal).toBe(true);
    expect(segs[0]!.externalId).toBe(segs[1]!.externalId);
    expect(segs[1]!.text).toBe('checkout is down');
    input.close();
  });

  it('advances externalId after speech_final so the next utterance is distinct', async () => {
    const input = new AsyncQueue<PcmChunk>();
    const collected = take(transcriber().stream(input), 2);
    input.push(chunk('Priya'));
    await untilSockets(1);

    fake.emitTranscript({ transcript: 'first', isFinal: true, speechFinal: true });
    fake.emitTranscript({ transcript: 'second', isFinal: true, speechFinal: true });

    const segs = await collected;
    expect(segs[0]!.externalId).not.toBe(segs[1]!.externalId);
    input.close();
  });

  it('tags segments with the speaker and meeting id', async () => {
    const input = new AsyncQueue<PcmChunk>();
    const collected = take(transcriber().stream(input), 1);
    input.push(chunk('Priya'));
    await untilSockets(1);
    fake.emitTranscript({ transcript: 'hello', isFinal: true });
    const segs = await collected;
    expect(segs[0]!.speaker).toBe('Priya');
    expect(segs[0]!.meetingId).toBe(meetingId);
    input.close();
  });

  it('drops empty transcripts rather than emitting blank segments', async () => {
    const input = new AsyncQueue<PcmChunk>();
    const collected = take(transcriber().stream(input), 1);
    input.push(chunk('Priya'));
    await untilSockets(1);
    fake.emitTranscript({ transcript: '   ', isFinal: true });
    fake.emitTranscript({ transcript: 'real text', isFinal: true });
    const segs = await collected;
    expect(segs[0]!.text).toBe('real text');
    input.close();
  });
});
