# v2 Step 1 — Live Discord Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The team can sit in a real Discord voice channel, type `/clausetrace join`, talk, and see a live transcript; `/clausetrace end` closes the meeting. Short network drops (Deepgram or Discord voice) recover on their own.

**Architecture:**
- The slash commands drive the api endpoints that already exist. `POST /api/incidents` with a `channelId` already makes the api publish a `join` control command. The worker's control loop then posts the consent notice and starts capture.
- The bot logic is a pure handler (`BotCommand → BotReply`) behind a `CommandGatewayPort`, so it is tested with a `FakeDiscordGateway` and a `FakeMeetingsApi`. `DiscordClient` is the only code that touches discord.js.
- Reliability is handled by two small units, each tested without a network:
  - `DeepgramConnection`: KeepAlive, buffering, and reconnect with backoff.
  - `watchVoiceConnection`: grace period, then rejoin, then give up.

**Tech Stack:** TypeScript, Node 20+, discord.js 14.27.0, @discordjs/voice 0.19.2 (DAVE end-to-end encryption via @snazzah/davey), ws, vitest.

**Spec:** `docs/superpowers/specs/2026-10-15-team-memory-copilot-design.md`, §6 steps 1 and 8, §8 Audio and Discord, §12 step 1.

## Global Constraints

- This step uses the existing `/api/incidents` endpoints unchanged. Renaming to "meetings" is step 2. Inside the worker, new code says "meeting"; the HTTP paths still say `incidents`.
- One active meeting per worker process. The worker holds a single voice connection.
- CI uses fakes only. No test may need a Discord token, a Deepgram key or network access.
- Run every test command from the repo root (`E:\clausetrace-ai`). Fixture paths are relative to the root, so running from inside `apps/ingest-worker` fails `factory.test.ts` for unrelated reasons.
- Tests that touch Redis (`control-loop`, `pipeline-*`) need `pnpm db:up` first.
- Deepgram KeepAlive every 5 s. Reconnect up to 5 attempts with exponential backoff from 250 ms. Buffer at most 5 s of audio while reconnecting.
- Voice watchdog: 5 s grace period, then 3 rejoin attempts with exponential backoff from 1 s, then give up.
- Slash commands must acknowledge within 3 s, so always `deferReply` first.
- Keep the existing comment style: short "why" comments, no "what" comments.

## Facts verified while writing this plan

- `apps/ingest-worker/src/discord/client.ts:37` waits for the `'clientReady'` event, but the installed discord.js (14.16.3) emits `'ready'`. `connect()` can hang forever. discord.js 14.27.0 emits `clientReady` (exposed as `Events.ClientReady`).
- The installed `@discordjs/voice` 0.17.0 has no DAVE support. Discord voice servers now require DAVE end-to-end encryption, so the bot may not be able to join at all. 0.19.2 depends on `@snazzah/davey`.
- `DiscordClient.leave()` closes `this.out` for good, so a second meeting in the same worker process gets no speakers.
- `DeepgramTranscriber` fails the whole stream on any socket `error`, and sends nothing while a speaker is silent, so Deepgram closes the socket after about 10 s of silence.
- An error from the audio source is swallowed by the Deepgram pump (`pump.catch(() => undefined)`). A lost voice connection therefore looks like a transcript that ended normally, and `runIngest` never reports `DOWN`.

## File map

| File | Status | Responsibility |
|---|---|---|
| `apps/ingest-worker/package.json` | modify | bump discord.js and @discordjs/voice |
| `apps/ingest-worker/src/discord/client.ts` | modify | ready event, fresh speaker queue per join, watchdog wiring, `serveCommands` |
| `apps/ingest-worker/src/transcribers/deepgram-connection.ts` | create | one speaker's resilient socket |
| `apps/ingest-worker/src/transcribers/deepgram.ts` | modify | use `DeepgramConnection`; propagate source failure |
| `apps/ingest-worker/src/discord/voice-watchdog.ts` | create | disconnect → grace → rejoin → give up |
| `apps/ingest-worker/src/bot/commands.ts` | create | slash command definitions, `BotCommand`/`BotReply` types, `toBotCommand` |
| `apps/ingest-worker/src/bot/meetings-api.ts` | create | `MeetingsApi` port + HTTP implementation |
| `apps/ingest-worker/src/bot/handler.ts` | create | pure command handling + session tracking; `startBot` |
| `apps/ingest-worker/src/bot/ports.ts` | create | `CommandGatewayPort` |
| `apps/ingest-worker/src/index.ts` | modify | wire the bot in daemon mode |
| `apps/ingest-worker/test/fakes/deepgram-server.ts` | modify | record text frames separately, `dropAll()` |
| `apps/ingest-worker/test/fakes/discord.ts` | modify | add `FakeDiscordGateway` |
| `apps/ingest-worker/test/fakes/meetings-api.ts` | create | `FakeMeetingsApi` |
| `apps/ingest-worker/test/deepgram-resilience.test.ts` | create | KeepAlive, reconnect, give-up, source failure |
| `apps/ingest-worker/test/voice-watchdog.test.ts` | create | watchdog behaviour |
| `apps/ingest-worker/test/bot-commands.test.ts` | create | `toBotCommand` |
| `apps/ingest-worker/test/meetings-api.test.ts` | create | HTTP client |
| `apps/ingest-worker/test/bot-handler.test.ts` | create | join/end flows through `FakeDiscordGateway` |
| `scripts/create-org.mjs` | create | create an org and print its id for `ORG_ID` |
| `.env.example` | modify | `ORG_ID`, `WEB_URL`, `API_TOKEN` |
| `docs/discord-live.md` | create | bot setup + live verification checklist |

---

### Task 1: Upgrade the Discord libraries and fix the ready wait

**Files:**
- Modify: `apps/ingest-worker/package.json`
- Modify: `apps/ingest-worker/src/discord/client.ts:1,33-39`

**Interfaces:**
- Consumes: nothing new.
- Produces: `DiscordClient.connect()` resolves once the gateway is ready on discord.js 14.27.0.

- [ ] **Step 1: Bump the dependencies**

In `apps/ingest-worker/package.json`, change these two lines:

```json
    "discord.js": "14.27.0",
    "@discordjs/voice": "0.19.2",
```

Run: `pnpm install`
Expected: the lockfile updates. `@snazzah/davey` appears under `@discordjs/voice`'s dependencies (`pnpm why @snazzah/davey` lists it).

- [ ] **Step 2: Wait on the named event constant**

In `src/discord/client.ts`, change the import on line 1:

```ts
import { Client, GatewayIntentBits, ChannelType, Events } from 'discord.js';
```

Replace `connect()`:

```ts
  async connect(): Promise<void> {
    // Listen before logging in: the ready event can fire before login() resolves,
    // and a listener attached afterwards would wait forever.
    const ready = new Promise<void>((resolve) => this.client.once(Events.ClientReady, () => resolve()));
    await this.client.login(this.opts.token);
    await ready;
  }
```

- [ ] **Step 3: Typecheck and run the worker suite**

Run: `pnpm --filter @clausetrace/ingest-worker typecheck`
Expected: no errors. If `joinVoiceChannel`'s `adapterCreator` cast or `prism` import now errors, keep the existing `as unknown as DiscordGatewayAdapterCreator` cast. Do not change behaviour.

Run: `pnpm db:up` then `pnpm exec vitest run apps/ingest-worker`
Expected: all tests pass.

- [ ] **Step 4: Commit**

```bash
git add apps/ingest-worker/package.json pnpm-lock.yaml apps/ingest-worker/src/discord/client.ts
git commit -m "fix(worker): DAVE-capable discord voice, and a ready wait that cannot hang"
```

---

### Task 2: `DeepgramConnection` with KeepAlive and buffering

**Files:**
- Create: `apps/ingest-worker/src/transcribers/deepgram-connection.ts`
- Modify: `apps/ingest-worker/test/fakes/deepgram-server.ts`
- Test: `apps/ingest-worker/test/deepgram-resilience.test.ts`

**Interfaces:**
- Produces:

```ts
export interface DeepgramConnectionOptions {
  url: string;
  apiKey: string;
  keepAliveMs: number;
  maxAttempts: number;
  baseDelayMs: number;
  maxBufferBytes: number;
  onMessage: (raw: string) => void;
  onReconnect: () => void;
  onGiveUp: (err: Error) => void;
}
export class DeepgramConnection {
  constructor(opts: DeepgramConnectionOptions);
  send(audio: Buffer): void;
  close(): void;
}
```

- [ ] **Step 1: Extend the fake server**

Replace `apps/ingest-worker/test/fakes/deepgram-server.ts` with:

```ts
import { WebSocketServer, WebSocket } from 'ws';
import type { AddressInfo } from 'node:net';

export interface FakeDeepgram {
  url: string;
  /** Number of sockets opened so far, including reconnects. */
  readonly sockets: number;
  /** Binary (audio) bytes only; control frames are recorded in textFrames(). */
  receivedBytes(): number;
  textFrames(): string[];
  lastQuery(): URLSearchParams;
  lastAuthHeader(): string | undefined;
  emitTranscript(o: { transcript: string; isFinal: boolean; speechFinal?: boolean }): void;
  /** Kills every open client socket, as a network drop would. */
  dropAll(): void;
  close(): Promise<void>;
}

/** A local WebSocket server that speaks Deepgram's Results message shape. */
export async function startFakeDeepgram(): Promise<FakeDeepgram> {
  const wss = new WebSocketServer({ port: 0 });
  const clients: WebSocket[] = [];
  const texts: string[] = [];
  let bytes = 0;
  let query = new URLSearchParams();
  let auth: string | undefined;

  wss.on('connection', (socket, req) => {
    clients.push(socket);
    query = new URLSearchParams((req.url ?? '').split('?')[1] ?? '');
    auth = req.headers.authorization;
    socket.on('message', (data: Buffer, isBinary: boolean) => {
      if (isBinary) bytes += data.length;
      else texts.push(data.toString('utf8'));
    });
  });

  await new Promise<void>((r) => wss.once('listening', r));
  const port = (wss.address() as AddressInfo).port;
  const open = () => clients.filter((c) => c.readyState === WebSocket.OPEN);

  return {
    url: `ws://localhost:${port}`,
    get sockets() {
      return clients.length;
    },
    receivedBytes: () => bytes,
    textFrames: () => [...texts],
    lastQuery: () => query,
    lastAuthHeader: () => auth,
    emitTranscript({ transcript, isFinal, speechFinal = isFinal }) {
      const frame = JSON.stringify({
        type: 'Results',
        is_final: isFinal,
        speech_final: speechFinal,
        channel: { alternatives: [{ transcript, confidence: 0.97 }] },
      });
      for (const c of open()) c.send(frame);
    },
    dropAll() {
      for (const c of open()) c.terminate();
    },
    async close() {
      for (const c of clients) c.terminate();
      await new Promise<void>((r) => wss.close(() => r()));
    },
  };
}
```

Run: `pnpm exec vitest run apps/ingest-worker/test/deepgram.test.ts`
Expected: PASS (the existing tests still hold: the audio byte count is unchanged and transcripts still reach open sockets).

- [ ] **Step 2: Write the failing tests**

Create `apps/ingest-worker/test/deepgram-resilience.test.ts`:

```ts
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
```

- [ ] **Step 3: Run to verify it fails**

Run: `pnpm exec vitest run apps/ingest-worker/test/deepgram-resilience.test.ts`
Expected: FAIL, because `../src/transcribers/deepgram-connection.js` cannot be resolved.

- [ ] **Step 4: Implement**

Create `apps/ingest-worker/src/transcribers/deepgram-connection.ts`:

```ts
import WebSocket from 'ws';

export interface DeepgramConnectionOptions {
  url: string;
  apiKey: string;
  /** Deepgram closes a socket that hears nothing for ~10 s; Discord sends nothing while a speaker is quiet. */
  keepAliveMs: number;
  maxAttempts: number;
  baseDelayMs: number;
  /** Audio held while (re)connecting. Beyond this the oldest audio is dropped: late transcript beats none. */
  maxBufferBytes: number;
  onMessage: (raw: string) => void;
  onReconnect: () => void;
  onGiveUp: (err: Error) => void;
}

/** One speaker's socket to Deepgram, kept alive through silence and short network drops. */
export class DeepgramConnection {
  private socket!: WebSocket;
  private pending: Buffer[] = [];
  private pendingBytes = 0;
  private attempts = 0;
  private stopped = false;
  private keepAlive: NodeJS.Timeout | null = null;
  private retry: NodeJS.Timeout | null = null;

  constructor(private readonly opts: DeepgramConnectionOptions) {
    this.open();
  }

  send(audio: Buffer): void {
    if (this.stopped) return;
    if (this.socket.readyState === WebSocket.OPEN) {
      this.socket.send(audio);
      return;
    }
    this.pending.push(audio);
    this.pendingBytes += audio.length;
    while (this.pendingBytes > this.opts.maxBufferBytes && this.pending.length > 0) {
      this.pendingBytes -= this.pending.shift()!.length;
    }
  }

  close(): void {
    if (this.stopped) return;
    this.stopped = true;
    this.clearTimers();
    if (this.socket.readyState === WebSocket.OPEN) {
      // CloseStream tells Deepgram to flush pending audio before hanging up.
      this.socket.send(JSON.stringify({ type: 'CloseStream' }));
      this.socket.close();
    } else if (this.socket.readyState === WebSocket.CONNECTING) {
      this.socket.terminate();
    }
  }

  private open(): void {
    const socket = new WebSocket(this.opts.url, {
      headers: { Authorization: `Token ${this.opts.apiKey}` },
    });
    this.socket = socket;

    socket.on('open', () => {
      if (this.attempts > 0) this.opts.onReconnect();
      this.attempts = 0;
      for (const audio of this.pending) socket.send(audio);
      this.pending = [];
      this.pendingBytes = 0;
      this.keepAlive = setInterval(() => {
        if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: 'KeepAlive' }));
      }, this.opts.keepAliveMs);
    });

    socket.on('message', (raw: Buffer) => this.opts.onMessage(raw.toString('utf8')));

    // ws always follows 'error' with 'close', so recovery is decided once, there.
    socket.on('error', () => undefined);

    socket.on('close', () => {
      this.clearTimers();
      if (this.stopped) return;
      this.attempts++;
      if (this.attempts > this.opts.maxAttempts) {
        this.stopped = true;
        this.opts.onGiveUp(
          new Error(`deepgram connection lost after ${this.opts.maxAttempts} reconnect attempts`),
        );
        return;
      }
      this.retry = setTimeout(() => this.open(), this.opts.baseDelayMs * 2 ** (this.attempts - 1));
    });
  }

  private clearTimers(): void {
    if (this.keepAlive !== null) clearInterval(this.keepAlive);
    if (this.retry !== null) clearTimeout(this.retry);
    this.keepAlive = null;
    this.retry = null;
  }
}
```

Note on the cap test: with `maxBufferBytes: 250`, the third 100-byte push brings the total to 300 > 250, so the oldest buffer is dropped and 200 bytes remain.

- [ ] **Step 5: Run to verify it passes**

Run: `pnpm exec vitest run apps/ingest-worker/test/deepgram-resilience.test.ts`
Expected: 6 passed.

- [ ] **Step 6: Commit**

```bash
git add apps/ingest-worker/src/transcribers/deepgram-connection.ts apps/ingest-worker/test/fakes/deepgram-server.ts apps/ingest-worker/test/deepgram-resilience.test.ts
git commit -m "feat(worker): a deepgram socket that survives silence and short drops"
```

---

### Task 3: Use `DeepgramConnection` in the transcriber; surface source failures

**Files:**
- Modify: `apps/ingest-worker/src/transcribers/deepgram.ts` (whole file)
- Test: `apps/ingest-worker/test/deepgram-resilience.test.ts` (append)

**Interfaces:**
- Consumes: `DeepgramConnection` (Task 2).
- Produces: `DeepgramOptions` gains `keepAliveMs?: number` and `reconnect?: { attempts?: number; baseDelayMs?: number }`. `stream()` now throws when its input throws.

- [ ] **Step 1: Write the failing tests**

Append to `apps/ingest-worker/test/deepgram-resilience.test.ts`. Move the two new `import` lines up to join the existing imports at the top of the file. The new tests reuse that file's `fake` and `until`.

```ts
import { AsyncQueue, BYTES_PER_MS, type PcmChunk, type TranscriptSegment } from '@clausetrace/shared';
import { DeepgramTranscriber } from '../src/transcribers/deepgram.js';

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
```

- [ ] **Step 2: Run to verify it fails**

Run: `pnpm exec vitest run apps/ingest-worker/test/deepgram-resilience.test.ts`
Expected: the two new tests FAIL. In the first, the dropped socket fails the whole stream, so the transcript after the drop never arrives. In the second, the stream ends normally instead of rejecting, because the old pump swallows the source error.

- [ ] **Step 3: Implement**

Replace `apps/ingest-worker/src/transcribers/deepgram.ts` with:

```ts
import {
  AsyncQueue,
  BYTES_PER_MS,
  type AudioTranscriber,
  type PcmChunk,
  type TranscriptSegment,
} from '@clausetrace/shared';
import { parseDeepgramMessage } from './deepgram-protocol.js';
import { DeepgramConnection } from './deepgram-connection.js';
import { keytermParams } from './keyterms.js';

export interface DeepgramOptions {
  apiKey: string;
  /** Override for tests. Defaults to Deepgram's production endpoint. */
  baseUrl?: string;
  keyterms?: string[];
  model?: string;
  keepAliveMs?: number;
  reconnect?: { attempts?: number; baseDelayMs?: number };
}

interface Speaker {
  conn: DeepgramConnection;
  /** Bumped on speech_final, and on reconnect, so the next utterance gets a fresh externalId. */
  utterance: number;
}

const SPEAKER_UNKNOWN = 'unknown';
const BUFFER_MS = 5_000;

export class DeepgramTranscriber implements AudioTranscriber {
  constructor(private readonly opts: DeepgramOptions) {}

  private url(): string {
    const base = this.opts.baseUrl ?? 'wss://api.deepgram.com';
    const params = [
      `model=${encodeURIComponent(this.opts.model ?? 'nova-3')}`,
      'encoding=linear16',
      'sample_rate=16000',
      'channels=1',
      'interim_results=true',
      'punctuate=true',
      ...keytermParams(this.opts.keyterms ?? []),
    ];
    return `${base}/v1/listen?${params.join('&')}`;
  }

  async *stream(chunks: AsyncIterable<PcmChunk>): AsyncIterable<TranscriptSegment> {
    const out = new AsyncQueue<TranscriptSegment>();
    const speakers = new Map<string, Speaker>();

    const connect = (speaker: string, incidentId: string): Speaker => {
      const state = { utterance: 0 } as Speaker;
      state.conn = new DeepgramConnection({
        url: this.url(),
        apiKey: this.opts.apiKey,
        keepAliveMs: this.opts.keepAliveMs ?? 5_000,
        maxAttempts: this.opts.reconnect?.attempts ?? 5,
        baseDelayMs: this.opts.reconnect?.baseDelayMs ?? 250,
        maxBufferBytes: BUFFER_MS * BYTES_PER_MS,
        onMessage: (raw) => {
          const msg = parseDeepgramMessage(raw);
          if (msg === null) return;

          const text = msg.channel.alternatives[0]!.transcript.trim();
          if (text === '') return; // Deepgram emits empty interims during silence.

          out.push({
            incidentId,
            externalId: `${speaker}:${state.utterance}`,
            speaker: speaker === SPEAKER_UNKNOWN ? null : speaker,
            text,
            isFinal: msg.is_final,
            ts: new Date().toISOString(),
          });

          if (msg.speech_final) state.utterance++;
        },
        // The utterance in flight when the socket dropped is abandoned; a fresh id
        // stops the next one's interims overwriting what was already said.
        onReconnect: () => {
          state.utterance++;
        },
        onGiveUp: (err) => out.fail(err),
      });
      return state;
    };

    const closeAll = (): void => {
      for (const s of speakers.values()) s.conn.close();
    };

    // The input loop MUST run concurrently with consumption of `out`. If the
    // generator awaited the loop before yielding, no segment would ever surface
    // — the loop only ends when the caller stops sending audio.
    const pump = (async () => {
      try {
        for await (const chunk of chunks) {
          const name = chunk.speaker ?? SPEAKER_UNKNOWN;
          let s = speakers.get(name);
          if (s === undefined) {
            s = connect(name, chunk.incidentId);
            speakers.set(name, s);
          }
          s.conn.send(Buffer.from(chunk.pcm));
        }
      } catch (err: unknown) {
        // A source that failed (the voice connection gave up) must read as a
        // failure, not as a meeting that went quiet.
        out.fail(err);
      } finally {
        closeAll();
        out.close();
      }
    })();

    try {
      yield* out;
    } finally {
      // Tear the sockets down immediately, but do NOT await the pump: it is
      // blocked reading `chunks`, which a caller that stopped consuming may
      // never close. Awaiting here would deadlock.
      closeAll();
      void pump.catch(() => undefined);
    }
  }
}
```

- [ ] **Step 4: Run all Deepgram tests**

Run: `pnpm exec vitest run apps/ingest-worker/test/deepgram.test.ts apps/ingest-worker/test/deepgram-resilience.test.ts`
Expected: all pass (8 existing + 8 resilience).

- [ ] **Step 5: Commit**

```bash
git add apps/ingest-worker/src/transcribers/deepgram.ts apps/ingest-worker/test/deepgram-resilience.test.ts
git commit -m "feat(worker): transcription survives drops, and a lost source reads as down"
```

---

### Task 4: Voice watchdog and a client that can host more than one meeting

**Files:**
- Create: `apps/ingest-worker/src/discord/voice-watchdog.ts`
- Modify: `apps/ingest-worker/src/discord/client.ts` (`out`, `join`, `leave`)
- Test: `apps/ingest-worker/test/voice-watchdog.test.ts`

**Interfaces:**
- Produces:

```ts
export interface WatchedConnection {
  readonly status: string;
  onStatus(listener: (status: string) => void): void;
  rejoin(): boolean;
  destroy(): void;
}
export interface WatchdogOptions {
  graceMs?: number;      // default 5000
  attempts?: number;     // default 3
  baseDelayMs?: number;  // default 1000
  onRecovered: () => void;
  onGiveUp: (err: Error) => void;
}
export function watchVoiceConnection(conn: WatchedConnection, opts: WatchdogOptions): () => void;
export const RECONNECTED_TEXT: string;
```

Status strings are `@discordjs/voice`'s `VoiceConnectionStatus` values: `'signalling' | 'connecting' | 'ready' | 'disconnected' | 'destroyed'`.

- [ ] **Step 1: Write the failing tests**

Create `apps/ingest-worker/test/voice-watchdog.test.ts`:

```ts
import { describe, it, expect } from 'vitest';
import { watchVoiceConnection, type WatchedConnection } from '../src/discord/voice-watchdog.js';

class FakeConnection implements WatchedConnection {
  status = 'ready';
  rejoins = 0;
  destroyed = false;
  /** When true, each rejoin() reaches 'ready' shortly after. */
  recoverOnRejoin = false;
  private readonly listeners: Array<(s: string) => void> = [];

  onStatus(listener: (s: string) => void): void {
    this.listeners.push(listener);
  }
  set(status: string): void {
    this.status = status;
    for (const l of this.listeners) l(status);
  }
  rejoin(): boolean {
    this.rejoins++;
    if (this.recoverOnRejoin) setTimeout(() => this.set('ready'), 5);
    return true;
  }
  destroy(): void {
    this.destroyed = true;
    this.set('destroyed');
  }
}

const fast = { graceMs: 30, attempts: 2, baseDelayMs: 10 };

function watch(conn: FakeConnection) {
  const events = { recovered: 0, gaveUp: null as Error | null };
  const stop = watchVoiceConnection(conn, {
    ...fast,
    onRecovered: () => events.recovered++,
    onGiveUp: (e) => (events.gaveUp = e),
  });
  return { events, stop };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('watchVoiceConnection', () => {
  it('does nothing when Discord recovers by itself within the grace period', async () => {
    const conn = new FakeConnection();
    const { events } = watch(conn);
    conn.set('disconnected');
    await sleep(5);
    conn.set('connecting');
    conn.set('ready');
    await sleep(60);
    expect(conn.rejoins).toBe(0);
    expect(events.recovered).toBe(1);
    expect(events.gaveUp).toBeNull();
  });

  it('rejoins after the grace period and reports recovery', async () => {
    const conn = new FakeConnection();
    conn.recoverOnRejoin = true;
    const { events } = watch(conn);
    conn.set('disconnected');
    await sleep(120);
    expect(conn.rejoins).toBe(1);
    expect(events.recovered).toBe(1);
  });

  it('gives up and destroys the connection after the last attempt', async () => {
    const conn = new FakeConnection();
    const { events } = watch(conn);
    conn.set('disconnected');
    await sleep(300);
    expect(conn.rejoins).toBe(2);
    expect(conn.destroyed).toBe(true);
    expect(events.gaveUp?.message).toMatch(/voice connection lost/);
  });

  it('ignores a destroy the worker asked for', async () => {
    const conn = new FakeConnection();
    const { events, stop } = watch(conn);
    stop();
    conn.destroy();
    conn.set('disconnected');
    await sleep(100);
    expect(conn.rejoins).toBe(0);
    expect(events.gaveUp).toBeNull();
  });
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `pnpm exec vitest run apps/ingest-worker/test/voice-watchdog.test.ts`
Expected: FAIL, because `../src/discord/voice-watchdog.js` cannot be resolved.

- [ ] **Step 3: Implement the watchdog**

Create `apps/ingest-worker/src/discord/voice-watchdog.ts`:

```ts
/** The slice of @discordjs/voice's VoiceConnection the watchdog needs, so tests can fake it. */
export interface WatchedConnection {
  readonly status: string;
  onStatus(listener: (status: string) => void): void;
  rejoin(): boolean;
  destroy(): void;
}

export interface WatchdogOptions {
  /** Discord moves bots between voice servers on its own; give it this long first. */
  graceMs?: number;
  attempts?: number;
  baseDelayMs?: number;
  onRecovered: () => void;
  onGiveUp: (err: Error) => void;
}

export const RECONNECTED_TEXT = '🟢 ClauseTrace reconnected to voice — transcription has resumed.';

/** Returns a function that stops watching; call it before a deliberate leave. */
export function watchVoiceConnection(conn: WatchedConnection, opts: WatchdogOptions): () => void {
  const graceMs = opts.graceMs ?? 5_000;
  const attempts = opts.attempts ?? 3;
  const baseDelayMs = opts.baseDelayMs ?? 1_000;
  let watching = true;
  let recovering = false;
  const waiters = new Set<(status: string) => void>();

  conn.onStatus((status) => {
    for (const w of waiters) w(status);
    if (!watching) return;
    if (status === 'destroyed') watching = false;
    else if (status === 'disconnected' && !recovering) void recover();
  });

  const readyWithin = (ms: number): Promise<boolean> =>
    new Promise((resolve) => {
      if (conn.status === 'ready') return resolve(true);
      const waiter = (status: string) => {
        if (status !== 'ready') return;
        clearTimeout(timer);
        waiters.delete(waiter);
        resolve(true);
      };
      const timer = setTimeout(() => {
        waiters.delete(waiter);
        resolve(false);
      }, ms);
      waiters.add(waiter);
    });

  async function recover(): Promise<void> {
    recovering = true;
    try {
      if (await readyWithin(graceMs)) {
        if (watching) opts.onRecovered();
        return;
      }
      for (let i = 0; i < attempts && watching; i++) {
        await new Promise((r) => setTimeout(r, baseDelayMs * 2 ** i));
        if (!watching) return;
        conn.rejoin();
        if (await readyWithin(graceMs)) {
          if (watching) opts.onRecovered();
          return;
        }
      }
      if (!watching) return;
      watching = false;
      conn.destroy();
      opts.onGiveUp(new Error(`voice connection lost after ${attempts} rejoin attempts`));
    } finally {
      recovering = false;
    }
  }

  return () => {
    watching = false;
  };
}
```

- [ ] **Step 4: Run to verify it passes**

Run: `pnpm exec vitest run apps/ingest-worker/test/voice-watchdog.test.ts`
Expected: 4 passed.

- [ ] **Step 5: Wire it into `DiscordClient`, and give each meeting a fresh speaker queue**

In `apps/ingest-worker/src/discord/client.ts`:

Add an import:

```ts
import { RECONNECTED_TEXT, watchVoiceConnection } from './voice-watchdog.js';
```

Change the two fields:

```ts
  // Replaced on every join: leave() closes the queue for good, and the next
  // meeting in this process must not inherit a finished one.
  private out = new AsyncQueue<SpeakerAudio>();
  private readonly open = new Set<string>();
  private unwatch: (() => void) | null = null;
```

In `join()`, directly after `const connection = joinVoiceChannel({...});`, replace `this.connection = connection;` with:

```ts
    this.connection = connection;
    this.out = new AsyncQueue<SpeakerAudio>();
    this.open.clear();
    this.unwatch = watchVoiceConnection(
      {
        get status() {
          return connection.state.status;
        },
        onStatus: (listener) => {
          connection.on('stateChange', (_old, next) => listener(next.status));
        },
        rejoin: () => connection.rejoin(),
        destroy: () => connection.destroy(),
      },
      {
        onRecovered: () => {
          void this.announce(channelId, RECONNECTED_TEXT).catch(() => undefined);
        },
        // Failing the speaker queue fails the source, which runIngest reports as ASR DOWN.
        onGiveUp: (err) => this.out.fail(err),
      },
    );
```

Replace `leave()`:

```ts
  async leave(): Promise<void> {
    this.unwatch?.();
    this.unwatch = null;
    this.connection?.destroy();
    this.connection = null;
    this.out.close();
  }
```

- [ ] **Step 6: Typecheck and run the worker suite**

Run: `pnpm --filter @clausetrace/ingest-worker typecheck`
Expected: no errors.

Run: `pnpm exec vitest run apps/ingest-worker`
Expected: all pass.

- [ ] **Step 7: Commit**

```bash
git add apps/ingest-worker/src/discord/voice-watchdog.ts apps/ingest-worker/src/discord/client.ts apps/ingest-worker/test/voice-watchdog.test.ts
git commit -m "feat(worker): rejoin dropped voice connections, and host more than one meeting per process"
```

---

### Task 5: Slash command definitions and translation

**Files:**
- Create: `apps/ingest-worker/src/bot/commands.ts`
- Test: `apps/ingest-worker/test/bot-commands.test.ts`

**Interfaces:**
- Produces:

```ts
export interface VoiceChannelRef { id: string; name: string }
export type BotCommand =
  | { kind: 'join'; userId: string; voiceChannel: VoiceChannelRef | null; title: string | null }
  | { kind: 'end'; userId: string; voiceChannel: VoiceChannelRef | null };
export interface BotReply { text: string; ephemeral: boolean }
export const COMMAND_NAME = 'clausetrace';
export const COMMANDS: readonly object[];          // passed to application.commands.set
export interface InteractionLike { ... }           // see code
export function toBotCommand(i: InteractionLike): BotCommand | null;
```

- [ ] **Step 1: Write the failing test**

Create `apps/ingest-worker/test/bot-commands.test.ts`:

```ts
import { describe, it, expect } from 'vitest';
import { COMMANDS, toBotCommand, type InteractionLike } from '../src/bot/commands.js';

function interaction(o: {
  name?: string;
  sub: string;
  title?: string | null;
  voice?: { channelId: string; name: string } | null;
}): InteractionLike {
  return {
    commandName: o.name ?? 'clausetrace',
    user: { id: 'u1' },
    options: {
      getSubcommand: () => o.sub,
      getString: (n: string) => (n === 'title' ? (o.title ?? null) : null),
    },
    voiceOf: () =>
      o.voice ? { channelId: o.voice.channelId, channelName: o.voice.name } : null,
  };
}

describe('toBotCommand', () => {
  it('maps join with the caller voice channel and title', () => {
    expect(
      toBotCommand(interaction({ sub: 'join', title: 'Sprint planning', voice: { channelId: 'v1', name: 'General' } })),
    ).toEqual({ kind: 'join', userId: 'u1', voiceChannel: { id: 'v1', name: 'General' }, title: 'Sprint planning' });
  });

  it('maps a caller who is not in voice to a null channel', () => {
    expect(toBotCommand(interaction({ sub: 'end', voice: null }))).toEqual({
      kind: 'end',
      userId: 'u1',
      voiceChannel: null,
    });
  });

  it('ignores other commands and unknown subcommands', () => {
    expect(toBotCommand(interaction({ name: 'other', sub: 'join' }))).toBeNull();
    expect(toBotCommand(interaction({ sub: 'dance' }))).toBeNull();
  });

  it('defines one command with join and end subcommands', () => {
    const def = COMMANDS[0] as { name: string; options: Array<{ name: string }> };
    expect(COMMANDS).toHaveLength(1);
    expect(def.name).toBe('clausetrace');
    expect(def.options.map((o) => o.name)).toEqual(['join', 'end']);
  });
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `pnpm exec vitest run apps/ingest-worker/test/bot-commands.test.ts`
Expected: FAIL, because the module cannot be resolved.

- [ ] **Step 3: Implement**

Create `apps/ingest-worker/src/bot/commands.ts`:

```ts
export interface VoiceChannelRef {
  id: string;
  name: string;
}

export type BotCommand =
  | { kind: 'join'; userId: string; voiceChannel: VoiceChannelRef | null; title: string | null }
  | { kind: 'end'; userId: string; voiceChannel: VoiceChannelRef | null };

export interface BotReply {
  text: string;
  /** Visible only to the caller: used for mistakes, never for meeting events. */
  ephemeral: boolean;
}

export const COMMAND_NAME = 'clausetrace';

// Discord's numeric option types: 1 = subcommand, 3 = string.
export const COMMANDS = [
  {
    name: COMMAND_NAME,
    description: 'ClauseTrace meeting copilot',
    options: [
      {
        type: 1,
        name: 'join',
        description: 'Start taking notes in your current voice channel',
        options: [{ type: 3, name: 'title', description: 'What the meeting is about', required: false }],
      },
      { type: 1, name: 'end', description: 'End the meeting and write the summary' },
    ],
  },
] as const;

/** The slice of a discord.js ChatInputCommandInteraction the bot reads. */
export interface InteractionLike {
  commandName: string;
  user: { id: string };
  options: {
    getSubcommand(): string;
    getString(name: string): string | null;
  };
  /** The caller's current voice channel, or null when they are not in one. */
  voiceOf(): { channelId: string; channelName: string } | null;
}

export function toBotCommand(i: InteractionLike): BotCommand | null {
  if (i.commandName !== COMMAND_NAME) return null;
  const voice = i.voiceOf();
  const voiceChannel = voice === null ? null : { id: voice.channelId, name: voice.channelName };
  const sub = i.options.getSubcommand();
  if (sub === 'join') {
    return { kind: 'join', userId: i.user.id, voiceChannel, title: i.options.getString('title') };
  }
  if (sub === 'end') return { kind: 'end', userId: i.user.id, voiceChannel };
  return null;
}
```

- [ ] **Step 4: Run to verify it passes**

Run: `pnpm exec vitest run apps/ingest-worker/test/bot-commands.test.ts`
Expected: 4 passed.

- [ ] **Step 5: Commit**

```bash
git add apps/ingest-worker/src/bot/commands.ts apps/ingest-worker/test/bot-commands.test.ts
git commit -m "feat(worker): /clausetrace join and end command definitions"
```

---

### Task 6: `MeetingsApi`, the HTTP client to the api

**Files:**
- Create: `apps/ingest-worker/src/bot/meetings-api.ts`
- Create: `apps/ingest-worker/test/fakes/meetings-api.ts`
- Test: `apps/ingest-worker/test/meetings-api.test.ts`

**Interfaces:**
- Produces:

```ts
export interface MeetingsApi {
  open(input: { title: string; channelId: string }): Promise<string>; // returns meeting id
  close(id: string): Promise<void>;                                   // already-closed is success
  isOpen(id: string): Promise<boolean>;
}
export interface HttpMeetingsApiOptions {
  apiUrl: string; orgId: string; token?: string; timeoutMs?: number; fetchImpl?: typeof fetch;
}
export class HttpMeetingsApi implements MeetingsApi { constructor(opts: HttpMeetingsApiOptions) }
// test/fakes/meetings-api.ts
export class FakeMeetingsApi implements MeetingsApi {
  opened: Array<{ id: string; title: string; channelId: string }>;
  closed: string[];
  failNextOpen: Error | null;
}
```

- [ ] **Step 1: Write the failing test**

Create `apps/ingest-worker/test/meetings-api.test.ts`:

```ts
import { describe, it, expect } from 'vitest';
import { HttpMeetingsApi } from '../src/bot/meetings-api.js';

type Call = { url: string; init: RequestInit };

function fakeFetch(responses: Array<{ status: number; body?: unknown }>) {
  const calls: Call[] = [];
  const impl = (async (url: string | URL, init?: RequestInit) => {
    calls.push({ url: String(url), init: init ?? {} });
    const r = responses.shift() ?? { status: 500 };
    return new Response(r.body === undefined ? null : JSON.stringify(r.body), { status: r.status });
  }) as typeof fetch;
  return { calls, impl };
}

const ORG = '11111111-1111-4111-8111-111111111111';

describe('HttpMeetingsApi', () => {
  it('opens a meeting by creating an incident bound to the voice channel', async () => {
    const f = fakeFetch([{ status: 201, body: { id: 'm1' } }]);
    const api = new HttpMeetingsApi({ apiUrl: 'http://api', orgId: ORG, token: 't', fetchImpl: f.impl });

    expect(await api.open({ title: 'Standup', channelId: 'v1' })).toBe('m1');
    expect(f.calls[0]!.url).toBe('http://api/api/incidents');
    expect(JSON.parse(String(f.calls[0]!.init.body))).toEqual({
      orgId: ORG,
      title: 'Standup',
      severity: 'SEV-3',
      channelId: 'v1',
    });
    expect((f.calls[0]!.init.headers as Record<string, string>).authorization).toBe('Bearer t');
  });

  it('throws with the status when the api refuses to open', async () => {
    const f = fakeFetch([{ status: 500 }]);
    const api = new HttpMeetingsApi({ apiUrl: 'http://api', orgId: ORG, fetchImpl: f.impl });
    await expect(api.open({ title: 'x', channelId: 'v1' })).rejects.toThrow('500');
  });

  it('treats an already-closed meeting as closed', async () => {
    const f = fakeFetch([{ status: 409 }]);
    const api = new HttpMeetingsApi({ apiUrl: 'http://api', orgId: ORG, fetchImpl: f.impl });
    await expect(api.close('m1')).resolves.toBeUndefined();
    expect(f.calls[0]!.url).toBe('http://api/api/incidents/m1/close');
  });

  it('reports open only while closedAt is null', async () => {
    const f = fakeFetch([
      { status: 200, body: { closedAt: null } },
      { status: 200, body: { closedAt: '2026-10-15T10:00:00.000Z' } },
      { status: 404 },
    ]);
    const api = new HttpMeetingsApi({ apiUrl: 'http://api', orgId: ORG, fetchImpl: f.impl });
    expect(await api.isOpen('m1')).toBe(true);
    expect(await api.isOpen('m1')).toBe(false);
    expect(await api.isOpen('m1')).toBe(false);
  });
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `pnpm exec vitest run apps/ingest-worker/test/meetings-api.test.ts`
Expected: FAIL, because the module cannot be resolved.

- [ ] **Step 3: Implement**

Create `apps/ingest-worker/src/bot/meetings-api.ts`:

```ts
/**
 * The bot's only way to change meeting state. Opening goes through the api (not
 * straight to the control stream) so the meeting row, the consent record and the
 * dashboard all exist before anyone speaks.
 */
export interface MeetingsApi {
  open(input: { title: string; channelId: string }): Promise<string>;
  /** Resolves for a meeting that is already closed: the outcome the caller wanted. */
  close(id: string): Promise<void>;
  isOpen(id: string): Promise<boolean>;
}

export interface HttpMeetingsApiOptions {
  apiUrl: string;
  orgId: string;
  token?: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

export class HttpMeetingsApi implements MeetingsApi {
  private readonly fetch: typeof fetch;

  constructor(private readonly opts: HttpMeetingsApiOptions) {
    this.fetch = opts.fetchImpl ?? fetch;
  }

  private request(path: string, init: RequestInit = {}): Promise<Response> {
    const headers: Record<string, string> = { 'content-type': 'application/json' };
    if (this.opts.token) headers.authorization = `Bearer ${this.opts.token}`;
    return this.fetch(`${this.opts.apiUrl}${path}`, {
      ...init,
      headers,
      // A slash command has 15 minutes after deferring, but a hung api must not
      // leave the room staring at "thinking…".
      signal: AbortSignal.timeout(this.opts.timeoutMs ?? 8_000),
    });
  }

  async open(input: { title: string; channelId: string }): Promise<string> {
    const res = await this.request('/api/incidents', {
      method: 'POST',
      body: JSON.stringify({
        orgId: this.opts.orgId,
        title: input.title,
        severity: 'SEV-3',
        channelId: input.channelId,
      }),
    });
    if (res.status !== 201) throw new Error(`api refused to open the meeting: ${res.status}`);
    return ((await res.json()) as { id: string }).id;
  }

  async close(id: string): Promise<void> {
    const res = await this.request(`/api/incidents/${id}/close`, { method: 'POST' });
    if (!res.ok && res.status !== 409) throw new Error(`api refused to close the meeting: ${res.status}`);
  }

  async isOpen(id: string): Promise<boolean> {
    const res = await this.request(`/api/incidents/${id}`);
    if (!res.ok) return false;
    return ((await res.json()) as { closedAt: string | null }).closedAt === null;
  }
}
```

Create `apps/ingest-worker/test/fakes/meetings-api.ts`:

```ts
import type { MeetingsApi } from '../../src/bot/meetings-api.js';

export class FakeMeetingsApi implements MeetingsApi {
  readonly opened: Array<{ id: string; title: string; channelId: string }> = [];
  readonly closed: string[] = [];
  failNextOpen: Error | null = null;
  private n = 0;

  async open(input: { title: string; channelId: string }): Promise<string> {
    if (this.failNextOpen) {
      const err = this.failNextOpen;
      this.failNextOpen = null;
      throw err;
    }
    const id = `meeting-${++this.n}`;
    this.opened.push({ id, ...input });
    return id;
  }

  async close(id: string): Promise<void> {
    this.closed.push(id);
  }

  async isOpen(id: string): Promise<boolean> {
    return this.opened.some((m) => m.id === id) && !this.closed.includes(id);
  }
}
```

- [ ] **Step 4: Run to verify it passes**

Run: `pnpm exec vitest run apps/ingest-worker/test/meetings-api.test.ts`
Expected: 4 passed.

- [ ] **Step 5: Commit**

```bash
git add apps/ingest-worker/src/bot/meetings-api.ts apps/ingest-worker/test/fakes/meetings-api.ts apps/ingest-worker/test/meetings-api.test.ts
git commit -m "feat(worker): the bot opens and closes meetings through the api"
```

---

### Task 7: Command handler and `FakeDiscordGateway`

**Files:**
- Create: `apps/ingest-worker/src/bot/ports.ts`
- Create: `apps/ingest-worker/src/bot/handler.ts`
- Modify: `apps/ingest-worker/test/fakes/discord.ts` (append `FakeDiscordGateway`)
- Test: `apps/ingest-worker/test/bot-handler.test.ts`

**Interfaces:**
- Consumes: `BotCommand`, `BotReply`, `VoiceChannelRef` (Task 5); `MeetingsApi`, `FakeMeetingsApi` (Task 6).
- Produces:

```ts
// ports.ts
export interface CommandGatewayPort {
  serveCommands(handle: (cmd: BotCommand) => Promise<BotReply>): Promise<void>;
}
// handler.ts
export interface BotDeps { api: MeetingsApi; dashboardLink: (meetingId: string) => string }
export function createCommandHandler(deps: BotDeps): (cmd: BotCommand) => Promise<BotReply>;
export function startBot(gateway: CommandGatewayPort, deps: BotDeps): Promise<void>;
// test/fakes/discord.ts
export class FakeDiscordGateway implements CommandGatewayPort {
  registered: boolean;
  invoke(cmd: BotCommand): Promise<BotReply>;
}
```

Reply texts (the tests match on these fragments):
- join, caller not in voice → ephemeral, contains `Join a voice channel first`
- join, a meeting is already open in the same channel → ephemeral, contains `Already taking notes` and the dashboard link
- join, a meeting is open in a different channel → ephemeral, contains `already in <#otherId>`
- join, success → public, contains `<#channelId>`, the title, and the dashboard link
- join, api failure → ephemeral, contains `Couldn't start the meeting`
- end, nothing open for the caller → ephemeral, contains `No meeting is running`
- end, success → public, contains `Meeting ended` and the dashboard link

- [ ] **Step 1: Add the fake gateway**

Append to `apps/ingest-worker/test/fakes/discord.ts`:

```ts
import type { BotCommand, BotReply } from '../../src/bot/commands.js';
import type { CommandGatewayPort } from '../../src/bot/ports.js';

/** Stands in for Discord's interaction stream: tests invoke commands directly. */
export class FakeDiscordGateway implements CommandGatewayPort {
  registered = false;
  private handle: ((cmd: BotCommand) => Promise<BotReply>) | null = null;

  async serveCommands(handle: (cmd: BotCommand) => Promise<BotReply>): Promise<void> {
    this.registered = true;
    this.handle = handle;
  }

  invoke(cmd: BotCommand): Promise<BotReply> {
    if (this.handle === null) throw new Error('serveCommands was never called');
    return this.handle(cmd);
  }
}
```

Move the two new `import type` lines to the top of the file, next to the existing imports.

- [ ] **Step 2: Write the failing test**

Create `apps/ingest-worker/test/bot-handler.test.ts`:

```ts
import { describe, it, expect, beforeEach } from 'vitest';
import { startBot } from '../src/bot/handler.js';
import type { BotCommand } from '../src/bot/commands.js';
import { FakeDiscordGateway } from './fakes/discord.js';
import { FakeMeetingsApi } from './fakes/meetings-api.js';

const general = { id: 'v1', name: 'General' };
const other = { id: 'v2', name: 'Design' };
const join = (voiceChannel: typeof general | null, title: string | null = null): BotCommand => ({
  kind: 'join',
  userId: 'u1',
  voiceChannel,
  title,
});
const end = (voiceChannel: typeof general | null): BotCommand => ({ kind: 'end', userId: 'u1', voiceChannel });

let gateway: FakeDiscordGateway;
let api: FakeMeetingsApi;

beforeEach(async () => {
  gateway = new FakeDiscordGateway();
  api = new FakeMeetingsApi();
  await startBot(gateway, { api, dashboardLink: (id) => `http://dash/?incident=${id}` });
});

describe('the ClauseTrace bot', () => {
  it('registers its commands on start', () => {
    expect(gateway.registered).toBe(true);
  });

  it('opens a meeting in the caller voice channel and links the dashboard', async () => {
    const reply = await gateway.invoke(join(general, 'Sprint planning'));
    expect(api.opened).toEqual([{ id: 'meeting-1', title: 'Sprint planning', channelId: 'v1' }]);
    expect(reply.ephemeral).toBe(false);
    expect(reply.text).toContain('<#v1>');
    expect(reply.text).toContain('Sprint planning');
    expect(reply.text).toContain('http://dash/?incident=meeting-1');
  });

  it('names an untitled meeting after its channel', async () => {
    await gateway.invoke(join(general));
    expect(api.opened[0]!.title).toBe('Meeting in General');
  });

  it('asks the caller to join voice first', async () => {
    const reply = await gateway.invoke(join(null));
    expect(reply).toMatchObject({ ephemeral: true });
    expect(reply.text).toContain('Join a voice channel first');
    expect(api.opened).toHaveLength(0);
  });

  it('does not open a second meeting in the same channel', async () => {
    await gateway.invoke(join(general));
    const reply = await gateway.invoke(join(general));
    expect(api.opened).toHaveLength(1);
    expect(reply.ephemeral).toBe(true);
    expect(reply.text).toContain('Already taking notes');
    expect(reply.text).toContain('http://dash/?incident=meeting-1');
  });

  it('opens a new meeting when the previous one was closed from the dashboard', async () => {
    await gateway.invoke(join(general));
    await api.close('meeting-1');
    const reply = await gateway.invoke(join(general));
    expect(api.opened).toHaveLength(2);
    expect(reply.ephemeral).toBe(false);
  });

  it('refuses a second channel while a meeting runs elsewhere', async () => {
    await gateway.invoke(join(general));
    const reply = await gateway.invoke(join(other));
    expect(reply.ephemeral).toBe(true);
    expect(reply.text).toContain('already in <#v1>');
    expect(api.opened).toHaveLength(1);
  });

  it('reports an api failure without recording a meeting', async () => {
    api.failNextOpen = new Error('api refused to open the meeting: 500');
    const reply = await gateway.invoke(join(general));
    expect(reply.ephemeral).toBe(true);
    expect(reply.text).toContain("Couldn't start the meeting");
    const retry = await gateway.invoke(join(general));
    expect(retry.ephemeral).toBe(false);
  });

  it('ends the meeting in the caller channel', async () => {
    await gateway.invoke(join(general));
    const reply = await gateway.invoke(end(general));
    expect(api.closed).toEqual(['meeting-1']);
    expect(reply.ephemeral).toBe(false);
    expect(reply.text).toContain('Meeting ended');
    expect(reply.text).toContain('http://dash/?incident=meeting-1');
  });

  it('ends the only running meeting when the caller has left voice', async () => {
    await gateway.invoke(join(general));
    await gateway.invoke(end(null));
    expect(api.closed).toEqual(['meeting-1']);
  });

  it('says so when there is nothing to end', async () => {
    const reply = await gateway.invoke(end(general));
    expect(reply.ephemeral).toBe(true);
    expect(reply.text).toContain('No meeting is running');
  });
});
```

- [ ] **Step 3: Run to verify it fails**

Run: `pnpm exec vitest run apps/ingest-worker/test/bot-handler.test.ts`
Expected: FAIL, because `../src/bot/handler.js` (and `ports.js`) cannot be resolved.

- [ ] **Step 4: Implement**

Create `apps/ingest-worker/src/bot/ports.ts`:

```ts
import type { BotCommand, BotReply } from './commands.js';

export interface CommandGatewayPort {
  /** Registers the slash commands and routes every invocation to `handle`. */
  serveCommands(handle: (cmd: BotCommand) => Promise<BotReply>): Promise<void>;
}
```

Create `apps/ingest-worker/src/bot/handler.ts`:

```ts
import type { BotCommand, BotReply, VoiceChannelRef } from './commands.js';
import type { MeetingsApi } from './meetings-api.js';
import type { CommandGatewayPort } from './ports.js';

export interface BotDeps {
  api: MeetingsApi;
  dashboardLink: (meetingId: string) => string;
}

const privately = (text: string): BotReply => ({ text, ephemeral: true });
const publicly = (text: string): BotReply => ({ text, ephemeral: false });

export function createCommandHandler(deps: BotDeps): (cmd: BotCommand) => Promise<BotReply> {
  // voice channel id → meeting id. In memory: a restarted worker has also left the
  // channel, so a forgotten meeting is one that is no longer being captured anyway.
  const sessions = new Map<string, string>();

  /** Drops sessions closed elsewhere (the dashboard's End button) so they cannot block a new one. */
  async function prune(): Promise<void> {
    for (const [channelId, meetingId] of sessions) {
      if (!(await deps.api.isOpen(meetingId))) sessions.delete(channelId);
    }
  }

  async function join(voice: VoiceChannelRef | null, title: string | null): Promise<BotReply> {
    if (voice === null) return privately('Join a voice channel first, then run `/clausetrace join`.');
    await prune();

    const here = sessions.get(voice.id);
    if (here !== undefined) {
      return privately(`Already taking notes in <#${voice.id}>: ${deps.dashboardLink(here)}`);
    }
    // One worker holds one voice connection.
    const elsewhere = [...sessions.keys()][0];
    if (elsewhere !== undefined) {
      return privately(`ClauseTrace is already in <#${elsewhere}>. End that meeting first.`);
    }

    const name = title ?? `Meeting in ${voice.name}`;
    try {
      const id = await deps.api.open({ title: name, channelId: voice.id });
      sessions.set(voice.id, id);
      return publicly(`🎙️ Taking notes for **${name}** in <#${voice.id}>. Live view: ${deps.dashboardLink(id)}`);
    } catch (err: unknown) {
      return privately(`Couldn't start the meeting: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  async function end(voice: VoiceChannelRef | null): Promise<BotReply> {
    await prune();
    let channelId = voice?.id;
    // Someone who already left voice can still end the only meeting there is.
    if (channelId === undefined || !sessions.has(channelId)) {
      channelId = sessions.size === 1 ? [...sessions.keys()][0] : undefined;
    }
    const meetingId = channelId === undefined ? undefined : sessions.get(channelId);
    if (channelId === undefined || meetingId === undefined) {
      return privately('No meeting is running in your voice channel.');
    }

    try {
      await deps.api.close(meetingId);
      sessions.delete(channelId);
      return publicly(`✅ Meeting ended. The summary is being written: ${deps.dashboardLink(meetingId)}`);
    } catch (err: unknown) {
      return privately(`Couldn't end the meeting: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  return (cmd) => (cmd.kind === 'join' ? join(cmd.voiceChannel, cmd.title) : end(cmd.voiceChannel));
}

export function startBot(gateway: CommandGatewayPort, deps: BotDeps): Promise<void> {
  return gateway.serveCommands(createCommandHandler(deps));
}
```

- [ ] **Step 5: Run to verify it passes**

Run: `pnpm exec vitest run apps/ingest-worker/test/bot-handler.test.ts`
Expected: 11 passed.

- [ ] **Step 6: Commit**

```bash
git add apps/ingest-worker/src/bot/ports.ts apps/ingest-worker/src/bot/handler.ts apps/ingest-worker/test/fakes/discord.ts apps/ingest-worker/test/bot-handler.test.ts
git commit -m "feat(worker): /clausetrace join and end, one meeting per worker"
```

---

### Task 8: `DiscordClient` serves commands, the worker starts the bot, and the live runbook

**Files:**
- Modify: `apps/ingest-worker/src/discord/client.ts` (implements `CommandGatewayPort`)
- Modify: `apps/ingest-worker/src/index.ts`
- Create: `scripts/create-org.mjs`
- Modify: `.env.example`
- Create: `docs/discord-live.md`

**Interfaces:**
- Consumes: `COMMANDS`, `toBotCommand`, `BotCommand`, `BotReply` (Task 5); `HttpMeetingsApi` (Task 6); `startBot`, `CommandGatewayPort` (Task 7).

- [ ] **Step 1: Implement `serveCommands` on `DiscordClient`**

In `apps/ingest-worker/src/discord/client.ts`, extend the discord.js import:

```ts
import { Client, GatewayIntentBits, ChannelType, Events, MessageFlags } from 'discord.js';
```

Add imports:

```ts
import { COMMANDS, toBotCommand, type BotCommand, type BotReply } from '../bot/commands.js';
import type { CommandGatewayPort } from '../bot/ports.js';
```

Change the class line to:

```ts
export class DiscordClient implements VoiceReceiverPort, AnnouncerPort, CommandGatewayPort {
```

Add this method after `announce()`:

```ts
  async serveCommands(handle: (cmd: BotCommand) => Promise<BotReply>): Promise<void> {
    // Guild-scoped: registered instantly, where global commands take up to an hour.
    await this.client.application!.commands.set(COMMANDS as never, this.opts.guildId);

    this.client.on(Events.InteractionCreate, (interaction) => {
      if (!interaction.isChatInputCommand()) return;
      const cmd = toBotCommand({
        commandName: interaction.commandName,
        user: { id: interaction.user.id },
        options: {
          getSubcommand: () => interaction.options.getSubcommand(),
          getString: (name) => interaction.options.getString(name),
        },
        voiceOf: () => {
          const state = interaction.guild?.voiceStates.cache.get(interaction.user.id);
          return state?.channelId && state.channel
            ? { channelId: state.channelId, channelName: state.channel.name }
            : null;
        },
      });
      if (cmd === null) return;

      void (async () => {
        // Discord drops an interaction not acknowledged within 3 s; opening a
        // meeting can take longer than that.
        await interaction.deferReply();
        // The handler reports its own failures; this catches the api being
        // unreachable, so the room never watches "thinking…" until it expires.
        const reply = await handle(cmd).catch(
          (err: unknown): BotReply => ({
            text: `Something went wrong: ${err instanceof Error ? err.message : String(err)}`,
            ephemeral: true,
          }),
        );
        if (reply.ephemeral) {
          // The visibility of a deferred reply is fixed at defer time, so a private
          // answer replaces the public placeholder.
          await interaction.deleteReply();
          await interaction.followUp({ content: reply.text, flags: MessageFlags.Ephemeral });
        } else {
          await interaction.editReply(reply.text);
        }
      })().catch((err: unknown) =>
        console.error(JSON.stringify({ msg: 'slash command failed', command: cmd.kind }), err),
      );
    });
  }
```

Run: `pnpm --filter @clausetrace/ingest-worker typecheck`
Expected: no errors. If `commands.set(COMMANDS as never, …)` is rejected, import `type RESTPostAPIApplicationCommandsJSONBody` from `discord.js` and cast with `COMMANDS as unknown as RESTPostAPIApplicationCommandsJSONBody[]`.

- [ ] **Step 2: Start the bot in daemon mode**

In `apps/ingest-worker/src/index.ts`, add imports:

```ts
import { startBot } from './bot/handler.js';
import { HttpMeetingsApi } from './bot/meetings-api.js';
```

Directly before `// Daemon mode: stay alive and capture whatever the API tells us to.`, insert:

```ts
if (discord) {
  const orgId = env.ORG_ID;
  if (orgId === undefined || orgId === '') {
    throw new Error('ORG_ID is required for AUDIO_SOURCE=discord (run: node scripts/create-org.mjs)');
  }
  const webUrl = env.WEB_URL ?? 'http://localhost:5173';
  await startBot(discord, {
    api: new HttpMeetingsApi({
      apiUrl,
      orgId,
      ...(env.API_TOKEN ? { token: env.API_TOKEN } : {}),
    }),
    dashboardLink: (id) => `${webUrl}/?incident=${id}`,
  });
}
```

- [ ] **Step 3: Org setup script and env**

Create `scripts/create-org.mjs`:

```js
// Creates an org for the Discord bot and prints its id: put it in .env as ORG_ID.
// Imports the BUILT api artifacts, like seed-demo-incident.mjs. Requires: pnpm -r build
import { createPool } from '../apps/api/dist/db/pool.js';
import { runMigrations } from '../apps/api/dist/db/migrate.js';
import { createOrg } from '../apps/api/dist/db/incidents.js';

const pool = createPool();
await runMigrations(pool);
console.log(await createOrg(pool, process.argv[2] ?? 'discord-team'));
await pool.end();
```

Append to `.env.example`:

```
# The Discord bot opens meetings in this org (node scripts/create-org.mjs prints one).
ORG_ID=
# Where the bot's "live view" links point.
WEB_URL=http://localhost:5173
# Only when the api runs with AUTH_JWT_SECRET set: a token whose org claim is ORG_ID.
API_TOKEN=
```

- [ ] **Step 4: Write the live runbook**

Create `docs/discord-live.md`:

````markdown
# Running ClauseTrace in a live Discord call

## One-time setup

1. In the Discord Developer Portal, create an application, then a bot. Copy the
   bot token. No privileged intents are needed.
2. Invite it with OAuth2 → URL Generator → scopes `bot` and `applications.commands`,
   and the permissions **View Channel**, **Connect**, **Speak** and **Send Messages**.
3. Copy your server id (Developer Mode → right-click the server → Copy Server ID).
4. `cp .env.example .env` and fill in `DISCORD_BOT_TOKEN`, `DISCORD_GUILD_ID` and
   `DEEPGRAM_API_KEY`, and set `AUDIO_SOURCE=discord` and `ASR_PROVIDER=deepgram`.
5. `pnpm db:up && pnpm -r build && node --env-file=.env scripts/create-org.mjs`,
   then put the printed id in `.env` as `ORG_ID`.

## Every session

Three terminals, from the repo root:

```bash
node --env-file=.env apps/api/dist/index.js
pnpm --filter @clausetrace/web dev
node --env-file=.env apps/ingest-worker/dist/index.js
```

The worker logs `ingest worker ready` once the bot is online and its commands are registered.

## Live verification checklist

Run this before every demo. Each line is something a fake cannot prove.

- [ ] `/clausetrace join` while in a voice channel: the bot joins, the consent
      notice appears in the channel chat, and the reply links the dashboard.
- [ ] Two people speak: both names appear in the dashboard transcript within ~2 s.
- [ ] Everyone stays silent for 30 s, then speaks: the transcript resumes (KeepAlive).
- [ ] Turn the worker machine's wi-fi off for 10 s, then on: the transcript resumes
      and no error shows on the ASR status.
- [ ] Right-click the bot → Disconnect: within ~10 s it rejoins and posts
      "ClauseTrace reconnected to voice".
- [ ] `/clausetrace end`: the bot leaves, the reply links the dashboard, and a
      summary appears there.
- [ ] `/clausetrace join` again in the same worker process: a second meeting works.
- [ ] `/clausetrace join` while not in voice: a private "Join a voice channel first".
````

- [ ] **Step 5: Run the whole worker suite and build**

Run: `pnpm --filter @clausetrace/ingest-worker typecheck && pnpm --filter @clausetrace/ingest-worker build`
Expected: no errors.

Run: `pnpm exec vitest run apps/ingest-worker`
Expected: all pass.

- [ ] **Step 6: Commit**

```bash
git add apps/ingest-worker/src/discord/client.ts apps/ingest-worker/src/index.ts scripts/create-org.mjs .env.example docs/discord-live.md
git commit -m "feat(worker): the bot answers slash commands; live Discord runbook"
```

- [ ] **Step 7: Live verification (manual, needs credentials)**

Follow `docs/discord-live.md` → *Live verification checklist* with at least one teammate in the channel. Record which lines passed. Any line that fails is a bug: fix it test-first in a follow-up task before starting step 2 of the spec.
