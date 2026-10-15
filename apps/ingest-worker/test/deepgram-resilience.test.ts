import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { DeepgramConnection, type DeepgramConnectionOptions } from '../src/transcribers/deepgram-connection.js';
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
    await until(() => fake.receivedBytes() > 0);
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
