import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { AsyncQueue, BYTES_PER_MS, type PcmChunk, type TranscriptSegment } from '@clausetrace/shared';
import { DeepgramConnection, type DeepgramConnectionOptions } from '../src/transcribers/deepgram-connection.js';
import { DeepgramTranscriber } from '../src/transcribers/deepgram.js';
import { startFakeDeepgram, type FakeDeepgram } from './fakes/deepgram-server.js';

let fake: FakeDeepgram;
let conn: DeepgramConnection | null = null;

beforeEach(async () => {
  fake = await startFakeDeepgram();
});
afterEach(async () => {
  conn?.close();
  conn = null;
  await fake.close();
});

async function until(cond: () => boolean, ms = 3000): Promise<void> {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (cond()) return;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error('condition not met in time');
}

function open(overrides: Partial<DeepgramConnectionOptions> = {}) {
  const events = { messages: [] as string[], reconnects: 0, gaveUp: null as Error | null };
  conn = new DeepgramConnection({
    url: fake.url,
    apiKey: 'k',
    keepAliveMs: 50,
    maxAttempts: 3,
    baseDelayMs: 10,
    maxBufferBytes: 1000,
    onMessage: (raw) => events.messages.push(raw),
    onReconnect: () => events.reconnects++,
    onGiveUp: (err) => (events.gaveUp = err),
    ...overrides,
  });
  return events;
}

describe('DeepgramConnection', () => {
  it('sends KeepAlive frames while the speaker is silent', async () => {
    open();
    await until(() => fake.textFrames().filter((t) => t.includes('KeepAlive')).length >= 2);
  });

  it('buffers audio sent before the socket opens, then flushes it', async () => {
    open();
    conn!.send(Buffer.alloc(100));
    conn!.send(Buffer.alloc(100));
    await until(() => fake.receivedBytes() === 200);
  });

  it('drops the oldest buffered audio beyond the cap', async () => {
    open({ maxBufferBytes: 250 });
    conn!.send(Buffer.alloc(100));
    conn!.send(Buffer.alloc(100));
    conn!.send(Buffer.alloc(100));
    // Wait for the full flush first: the frames can arrive in separate reads, and
    // asserting after the first one would race a slow machine.
    await until(() => fake.receivedBytes() >= 200);
    await new Promise((r) => setTimeout(r, 50));
    expect(fake.receivedBytes()).toBe(200);
  });

  it('reconnects after a drop and reports it', async () => {
    const events = open();
    await until(() => fake.sockets === 1);
    await new Promise((r) => setTimeout(r, 20));
    fake.dropAll();
    await until(() => fake.sockets === 2 && events.reconnects === 1);
    expect(events.gaveUp).toBeNull();
  });

  it('gives up after maxAttempts when the server is gone', async () => {
    const events = open({ maxAttempts: 2 });
    await until(() => fake.sockets === 1);
    await fake.close();
    await until(() => events.gaveUp !== null);
    expect(events.gaveUp!.message).toMatch(/2 reconnect attempts/);
  });

  it('does not reconnect after an intentional close', async () => {
    const events = open();
    await until(() => fake.sockets === 1);
    await new Promise((r) => setTimeout(r, 20));
    conn!.close();
    await new Promise((r) => setTimeout(r, 100));
    expect(fake.sockets).toBe(1);
    expect(events.reconnects).toBe(0);
    expect(fake.textFrames()).toContain(JSON.stringify({ type: 'CloseStream' }));
  });
});

const incidentId = '3f8a1c2e-0000-4000-8000-000000000030';
const chunk = (speaker: string): PcmChunk => ({
  incidentId,
  speaker,
  pcm: new Uint8Array(20 * BYTES_PER_MS),
  ts: '2026-10-15T10:00:00.000Z',
});

describe('DeepgramTranscriber resilience', () => {
  it('keeps transcribing after the socket drops, under a new utterance id', async () => {
    const input = new AsyncQueue<PcmChunk>();
    const t = new DeepgramTranscriber({ apiKey: 'k', baseUrl: fake.url, reconnect: { baseDelayMs: 10 } });
    const got: TranscriptSegment[] = [];
    const done = (async () => {
      for await (const s of t.stream(input)) {
        got.push(s);
        if (got.length === 2) break;
      }
    })();

    input.push(chunk('Priya'));
    await until(() => fake.sockets === 1);
    await new Promise((r) => setTimeout(r, 20));
    fake.emitTranscript({ transcript: 'before the drop', isFinal: false, speechFinal: false });
    await until(() => got.length === 1);

    fake.dropAll();
    await until(() => fake.sockets === 2);
    await new Promise((r) => setTimeout(r, 20));
    fake.emitTranscript({ transcript: 'after the drop', isFinal: true });
    await done;

    expect(got[1]!.text).toBe('after the drop');
    expect(got[1]!.externalId).not.toBe(got[0]!.externalId);
    input.close();
  });

  it('fails the stream when the audio source fails', async () => {
    const input = new AsyncQueue<PcmChunk>();
    const t = new DeepgramTranscriber({ apiKey: 'k', baseUrl: fake.url });
    input.push(chunk('Priya'));
    input.fail(new Error('voice connection lost'));
    await expect(
      (async () => {
        for await (const _ of t.stream(input)) void _;
      })(),
    ).rejects.toThrow('voice connection lost');
  });
});
