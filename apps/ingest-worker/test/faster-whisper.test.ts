import { describe, it, expect, afterEach } from 'vitest';
import { AsyncQueue, BYTES_PER_MS, type PcmChunk, type TranscriptSegment } from '@clausetrace/shared';
import { FasterWhisperTranscriber } from '../src/transcribers/faster-whisper.js';
import { startFakeWhisper, type FakeWhisper } from './fakes/whisper-server.js';

const incidentId = '3f8a1c2e-0000-4000-8000-000000000020';
let fake: FakeWhisper | undefined;

afterEach(async () => {
  await fake?.close();
  fake = undefined;
});

/** `ms` of silence from one speaker — the transcriber only cares about the length. */
const chunk = (ms: number, speaker: string | null = 'Priya'): PcmChunk => ({
  incidentId,
  speaker,
  pcm: new Uint8Array(ms * BYTES_PER_MS),
  ts: '2026-08-10T10:00:00.000Z',
});

async function collect(
  transcriber: FasterWhisperTranscriber,
  chunks: PcmChunk[],
): Promise<TranscriptSegment[]> {
  const queue = new AsyncQueue<PcmChunk>();
  for (const c of chunks) queue.push(c);
  queue.close();

  const out: TranscriptSegment[] = [];
  for await (const segment of transcriber.stream(queue)) out.push(segment);
  return out;
}

describe('FasterWhisperTranscriber', () => {
  it('transcribes a full window', async () => {
    fake = await startFakeWhisper(() => ({ text: 'payment-svc is throwing ERR_5011' }));
    const t = new FasterWhisperTranscriber({ baseUrl: fake.baseUrl, windowMs: 1000 });

    const segments = await collect(t, [chunk(1000)]);

    expect(segments).toHaveLength(1);
    expect(segments[0]?.text).toBe('payment-svc is throwing ERR_5011');
  });

  it('waits for a full window rather than posting every chunk', async () => {
    // Whisper's accuracy falls off on very short clips — it has no context to
    // disambiguate with, and technical identifiers are exactly what suffers.
    fake = await startFakeWhisper(() => ({ text: 'one' }));
    const t = new FasterWhisperTranscriber({ baseUrl: fake.baseUrl, windowMs: 1000 });

    await collect(t, [chunk(200), chunk(200)]);

    // Both chunks are short of a window, so the only call is the end-of-stream flush.
    expect(fake.calls).toHaveLength(1);
  });

  it('flushes a partial window when the stream ends', async () => {
    // The last words of a call are usually the resolution. Dropping them because
    // nobody spoke for another two seconds would lose the most useful part.
    fake = await startFakeWhisper(() => ({ text: 'and we are back' }));
    const t = new FasterWhisperTranscriber({ baseUrl: fake.baseUrl, windowMs: 4000 });

    const segments = await collect(t, [chunk(500)]);

    expect(segments.map((s) => s.text)).toEqual(['and we are back']);
  });

  it('emits one segment per window', async () => {
    fake = await startFakeWhisper((n) => ({ text: `window ${n}` }));
    const t = new FasterWhisperTranscriber({ baseUrl: fake.baseUrl, windowMs: 1000 });

    const segments = await collect(t, [chunk(1000), chunk(1000)]);

    expect(segments.map((s) => s.text)).toEqual(['window 1', 'window 2']);
  });

  it('gives each segment a distinct external id', async () => {
    // The api keys segments by external id, so a repeated one would overwrite the
    // previous window instead of appending to the transcript.
    fake = await startFakeWhisper((n) => ({ text: `window ${n}` }));
    const t = new FasterWhisperTranscriber({ baseUrl: fake.baseUrl, windowMs: 1000 });

    const ids = (await collect(t, [chunk(1000), chunk(1000)])).map((s) => s.externalId);

    expect(new Set(ids).size).toBe(2);
  });

  it('marks every segment final, because there are no interim results', async () => {
    fake = await startFakeWhisper(() => ({ text: 'something' }));
    const t = new FasterWhisperTranscriber({ baseUrl: fake.baseUrl, windowMs: 1000 });

    expect((await collect(t, [chunk(1000)]))[0]?.isFinal).toBe(true);
  });

  it('carries the speaker the audio came from', async () => {
    fake = await startFakeWhisper(() => ({ text: 'something' }));
    const t = new FasterWhisperTranscriber({ baseUrl: fake.baseUrl, windowMs: 1000 });

    expect((await collect(t, [chunk(1000, 'Dev')]))[0]?.speaker).toBe('Dev');
  });

  it('emits nothing for a window the model heard nothing in', async () => {
    // Silence is most of a war-room call. A segment of empty text would fill the
    // transcript with blank lines and trigger extraction on nothing.
    fake = await startFakeWhisper(() => ({ text: '   ' }));
    const t = new FasterWhisperTranscriber({ baseUrl: fake.baseUrl, windowMs: 1000 });

    expect(await collect(t, [chunk(1000)])).toEqual([]);
  });

  it('drops a window the server rejected and keeps the stream alive', async () => {
    fake = await startFakeWhisper((n) => (n === 1 ? { status: 500 } : { text: 'second' }));
    const t = new FasterWhisperTranscriber({ baseUrl: fake.baseUrl, windowMs: 1000 });

    const segments = await collect(t, [chunk(1000), chunk(1000)]);

    expect(segments.map((s) => s.text)).toEqual(['second']);
  });

  it('uploads a wav file and names the model', async () => {
    fake = await startFakeWhisper(() => ({ text: 'x' }));
    const t = new FasterWhisperTranscriber({
      baseUrl: fake.baseUrl,
      windowMs: 1000,
      model: 'Systran/faster-whisper-small',
    });

    await collect(t, [chunk(1000)]);

    expect(fake.calls[0]?.contentType).toContain('multipart/form-data');
    expect(fake.calls[0]?.model).toBe('Systran/faster-whisper-small');
    // The RIFF marker proves the header went with it: a server handed raw PCM
    // reports a format error, which is slow to diagnose from this end.
    expect(fake.calls[0]?.body.includes(Buffer.from('RIFF'))).toBe(true);
    expect(fake.calls[0]?.body.toString('latin1')).toContain('.wav');
  });

  it('defaults to a loopback address, because that is the whole claim', async () => {
    expect(new FasterWhisperTranscriber({}).baseUrl).toMatch(
      /^http:\/\/(127\.0\.0\.1|localhost):/,
    );
  });
});
