# ClauseTrace AI — Phase 2: Real Ingestion Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace `WavReplaySource` + `StubTranscriber` with real ingestion — a Discord bot capturing per-speaker voice and Deepgram streaming ASR — behind the interfaces Phase 1 already established, with the incident lifecycle driving bot join/leave.

**Architecture:** Discord delivers one Opus stream per speaker; Deepgram needs one WebSocket per speaker. Rather than change `AudioTranscriber.stream()`, `DeepgramTranscriber` demultiplexes internally on `chunk.speaker` (already present on `PcmChunk`), holding a connection per speaker and merging their results through an `AsyncQueue`. The API and the ingest worker are separate processes, so incident lifecycle commands travel over a Redis control stream rather than a function call. Every external service sits behind a port that is faked in tests, so the whole phase is CI-verifiable without credentials.

**Tech Stack:** TypeScript 5.5, Node 20, `discord.js` 14 + `@discordjs/voice` + `prism-media` (Opus decode), `ws` (Deepgram client and the fake server), Vitest 2, plus everything from Phase 1.

**Source spec:** `docs/superpowers/specs/2026-08-09-clausetrace-design.md` (§2.2, §3.2, §5.1, §5.2, §6)
**Predecessor:** `docs/superpowers/plans/2026-08-09-phase1-walking-skeleton.md` (merged, PR #13)

## Global Constraints

- **Node 20+**, **pnpm 9**, TypeScript `strict: true`. No `any` — `unknown` plus a Zod parse at every boundary.
- **Audio format is 16 kHz, 16-bit signed LE, mono** — 32 bytes per millisecond (`BYTES_PER_MS`). Discord delivers 48 kHz 16-bit **stereo**; conversion is exactly 2→1 channels and 3:1 decimation.
- **The Phase 1 interfaces do not change.** `AudioSource`, `AudioTranscriber`, `PcmChunk`, `TranscriptSegment` are consumed as-is from `@clausetrace/shared`.
- **No test may require a network credential.** Deepgram is tested against a local fake WebSocket server speaking its real message shape; Discord is tested against faked ports. CI stays hermetic.
- **Secrets never enter the repo.** `DEEPGRAM_API_KEY`, `DISCORD_BOT_TOKEN` are read from the environment; `.env` is gitignored.
- **`externalId` must be stable across interim → final** for a given utterance, because the web store upserts by `segmentId` and the DB has `unique (incident_id, external_id)`.
- **The consent notice is posted before the first byte of audio is captured**, and its message id persisted on the incident (spec §5.1, §6).
- **Interim segments are display-only** — never persisted, never sent to an LLM.
- **Commit after every task.** Conventional Commits.

---

## File Structure

| Path | Responsibility |
|---|---|
| `packages/shared/src/async-queue.ts` | `AsyncQueue<T>` — merge N producers into one async iterable |
| `packages/shared/src/pcm.ts` | `downmixStereoToMono`, `decimate48kTo16k` — pure PCM maths |
| `apps/ingest-worker/src/audio/vad.ts` | `createVadGate` — RMS energy gate with hangover |
| `apps/ingest-worker/src/transcribers/deepgram-protocol.ts` | Zod schemas for Deepgram's WS messages |
| `apps/ingest-worker/src/transcribers/deepgram.ts` | `DeepgramTranscriber` — one connection per speaker |
| `apps/ingest-worker/src/transcribers/keyterms.ts` | Technical vocabulary loaded and passed as keyterm boosts |
| `apps/ingest-worker/src/sources/discord-voice.ts` | `DiscordVoiceSource` over a `VoiceReceiverPort` |
| `apps/ingest-worker/src/discord/ports.ts` | `VoiceReceiverPort`, `AnnouncerPort` — the seams that get faked |
| `apps/ingest-worker/src/discord/client.ts` | Real discord.js implementations of both ports |
| `apps/ingest-worker/src/control.ts` | Redis control-stream consumer: join/leave commands |
| `apps/ingest-worker/src/factory.ts` | Env-driven source/transcriber selection |
| `packages/bus/src/control.ts` | `publishControl`, `consumeControl` on `control:ingest` |
| `apps/api/src/db/incidents.ts` | *(modify)* `closeIncident`, `setConsentMessageId`, `channelId` |
| `apps/api/src/server.ts` | *(modify)* `POST /api/incidents/:id/close`, `channelId` on create |
| `db/migrations/002_ingestion.sql` | `incidents.channel_id` |
| `apps/ingest-worker/test/fakes/deepgram-server.ts` | Fake Deepgram WS server for contract tests |
| `apps/ingest-worker/test/fakes/discord.ts` | Fake `VoiceReceiverPort` / `AnnouncerPort` |
| `scripts/live-check.mjs` | Credential-gated manual verification |

---

### Task 1: AsyncQueue

Merging N per-speaker transcriber connections into one output iterable needs a queue that can be pushed to from callbacks and consumed with `for await`. Nothing in Phase 1 provides this.

**Files:**
- Create: `packages/shared/src/async-queue.ts`
- Modify: `packages/shared/src/index.ts`
- Test: `packages/shared/test/async-queue.test.ts`

**Interfaces:**
- Consumes: nothing.
- Produces: `class AsyncQueue<T>` with `push(value: T): void`, `close(): void`, `fail(err: unknown): void`, and `[Symbol.asyncIterator](): AsyncIterator<T>`, exported from `@clausetrace/shared`.

- [x] **Step 1: Write the failing test**

`packages/shared/test/async-queue.test.ts`:
```ts
import { describe, it, expect } from 'vitest';
import { AsyncQueue } from '../src/async-queue.js';

async function collect<T>(it: AsyncIterable<T>): Promise<T[]> {
  const out: T[] = [];
  for await (const v of it) out.push(v);
  return out;
}

describe('AsyncQueue', () => {
  it('yields values pushed before iteration starts', async () => {
    const q = new AsyncQueue<number>();
    q.push(1);
    q.push(2);
    q.close();
    expect(await collect(q)).toEqual([1, 2]);
  });

  it('yields values pushed after the consumer is already waiting', async () => {
    const q = new AsyncQueue<number>();
    const collected = collect(q);
    await new Promise((r) => setTimeout(r, 10));
    q.push(7);
    q.push(8);
    q.close();
    expect(await collected).toEqual([7, 8]);
  });

  it('preserves push order across interleaved producers', async () => {
    const q = new AsyncQueue<string>();
    const collected = collect(q);
    q.push('a');
    await new Promise((r) => setTimeout(r, 5));
    q.push('b');
    q.push('c');
    q.close();
    expect(await collected).toEqual(['a', 'b', 'c']);
  });

  it('terminates iteration on close even with no values', async () => {
    const q = new AsyncQueue<number>();
    q.close();
    expect(await collect(q)).toEqual([]);
  });

  it('propagates a failure to the consumer', async () => {
    const q = new AsyncQueue<number>();
    q.push(1);
    q.fail(new Error('upstream died'));
    await expect(collect(q)).rejects.toThrow('upstream died');
  });

  it('ignores pushes after close', async () => {
    const q = new AsyncQueue<number>();
    q.push(1);
    q.close();
    q.push(2);
    expect(await collect(q)).toEqual([1]);
  });
});
```

- [x] **Step 2: Run the test to verify it fails**

Run: `pnpm vitest run packages/shared/test/async-queue.test.ts`
Expected: FAIL — `Cannot find module '../src/async-queue.js'`

- [x] **Step 3: Write the implementation**

`packages/shared/src/async-queue.ts`:
```ts
/**
 * A single-consumer async queue. Producers call push/close/fail from callbacks;
 * the consumer drains it with `for await`. Buffered values are always delivered
 * before termination, so a close() immediately after a push never loses data.
 */
export class AsyncQueue<T> implements AsyncIterable<T> {
  private readonly buffer: T[] = [];
  private closed = false;
  private failure: unknown = null;
  private wake: (() => void) | null = null;

  push(value: T): void {
    if (this.closed || this.failure !== null) return;
    this.buffer.push(value);
    this.signal();
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.signal();
  }

  fail(err: unknown): void {
    if (this.failure !== null) return;
    this.failure = err;
    this.signal();
  }

  private signal(): void {
    const w = this.wake;
    this.wake = null;
    if (w) w();
  }

  async *[Symbol.asyncIterator](): AsyncIterator<T> {
    for (;;) {
      while (this.buffer.length > 0) {
        yield this.buffer.shift() as T;
      }
      // Buffer drained first, so a value pushed just before fail() is still delivered.
      if (this.failure !== null) throw this.failure;
      if (this.closed) return;
      await new Promise<void>((resolve) => {
        this.wake = resolve;
      });
    }
  }
}
```

- [x] **Step 4: Export it**

Append to `packages/shared/src/index.ts`:
```ts
export * from './async-queue.js';
```

- [x] **Step 5: Run the tests to verify they pass**

Run: `pnpm vitest run packages/shared`
Expected: PASS — 12 tests (6 existing event tests + 6 new)

- [x] **Step 6: Commit**

```bash
git add packages/shared
git commit -m "feat: AsyncQueue for merging concurrent producers"
```

---

### Task 2: PCM conversion

Discord delivers 48 kHz 16-bit **stereo**; the pipeline requires 16 kHz 16-bit **mono**. Both conversions are exact integer ratios, so they are pure functions and belong in `shared` next to `BYTES_PER_MS`.

**Files:**
- Create: `packages/shared/src/pcm.ts`
- Modify: `packages/shared/src/index.ts`
- Test: `packages/shared/test/pcm.test.ts`

**Interfaces:**
- Consumes: nothing.
- Produces, from `@clausetrace/shared`:
  - `downmixStereoToMono(stereo: Buffer): Buffer` — interleaved L,R Int16LE → mono Int16LE, averaged
  - `decimate48kTo16k(mono48: Buffer): Buffer` — 3:1 box-filter decimation, Int16LE
  - `discordPcmToPipelinePcm(stereo48: Buffer): Buffer` — the two composed
  - `const DISCORD_SAMPLE_RATE = 48_000`

- [x] **Step 1: Write the failing test**

`packages/shared/test/pcm.test.ts`:
```ts
import { describe, it, expect } from 'vitest';
import {
  downmixStereoToMono,
  decimate48kTo16k,
  discordPcmToPipelinePcm,
} from '../src/pcm.js';

/** Builds an Int16LE buffer from a sample array. */
function pcm(samples: number[]): Buffer {
  const b = Buffer.alloc(samples.length * 2);
  samples.forEach((s, i) => b.writeInt16LE(s, i * 2));
  return b;
}

function samples(b: Buffer): number[] {
  const out: number[] = [];
  for (let i = 0; i + 1 < b.length; i += 2) out.push(b.readInt16LE(i));
  return out;
}

describe('downmixStereoToMono', () => {
  it('averages each L/R pair', () => {
    expect(samples(downmixStereoToMono(pcm([100, 200, -100, -200])))).toEqual([150, -150]);
  });

  it('halves the byte length', () => {
    expect(downmixStereoToMono(pcm([1, 2, 3, 4, 5, 6])).length).toBe(6);
  });

  it('does not overflow on two full-scale samples', () => {
    expect(samples(downmixStereoToMono(pcm([32767, 32767])))).toEqual([32767]);
  });

  it('drops a trailing unpaired sample rather than reading past the end', () => {
    expect(samples(downmixStereoToMono(pcm([10, 20, 30])))).toEqual([15]);
  });
});

describe('decimate48kTo16k', () => {
  it('averages every three samples into one', () => {
    expect(samples(decimate48kTo16k(pcm([30, 60, 90, 300, 600, 900])))).toEqual([60, 600]);
  });

  it('produces one third of the samples', () => {
    const input = pcm(new Array(30).fill(100));
    expect(samples(decimate48kTo16k(input))).toHaveLength(10);
  });

  it('drops a trailing partial group', () => {
    expect(samples(decimate48kTo16k(pcm([3, 3, 3, 9, 9])))).toEqual([3]);
  });
});

describe('discordPcmToPipelinePcm', () => {
  it('converts 6 stereo 48k frames into 1 mono 16k sample', () => {
    // 3 stereo pairs -> 3 mono @48k -> 1 mono @16k
    const stereo = pcm([100, 100, 200, 200, 300, 300]);
    expect(samples(discordPcmToPipelinePcm(stereo))).toEqual([200]);
  });

  it('yields exactly BYTES_PER_MS bytes per millisecond of input audio', () => {
    // 10 ms @48k stereo = 480 frames * 2 ch = 960 samples = 1920 bytes
    const tenMs = pcm(new Array(960).fill(0));
    expect(discordPcmToPipelinePcm(tenMs).length).toBe(320); // 10ms * 32 B/ms
  });
});
```

- [x] **Step 2: Run the test to verify it fails**

Run: `pnpm vitest run packages/shared/test/pcm.test.ts`
Expected: FAIL — `Cannot find module '../src/pcm.js'`

- [x] **Step 3: Write the implementation**

`packages/shared/src/pcm.ts`:
```ts
export const DISCORD_SAMPLE_RATE = 48_000;

/** Interleaved L,R Int16LE → mono Int16LE. A trailing unpaired sample is dropped. */
export function downmixStereoToMono(stereo: Buffer): Buffer {
  const frames = Math.floor(stereo.length / 4); // 2 channels * 2 bytes
  const out = Buffer.alloc(frames * 2);
  for (let i = 0; i < frames; i++) {
    const l = stereo.readInt16LE(i * 4);
    const r = stereo.readInt16LE(i * 4 + 2);
    // (l + r) / 2 cannot exceed Int16 range, so no clamping is needed.
    out.writeInt16LE(Math.round((l + r) / 2), i * 2);
  }
  return out;
}

/** 48 kHz → 16 kHz, exactly 3:1, box-filtered. A trailing partial group is dropped. */
export function decimate48kTo16k(mono48: Buffer): Buffer {
  const groups = Math.floor(mono48.length / 6); // 3 samples * 2 bytes
  const out = Buffer.alloc(groups * 2);
  for (let g = 0; g < groups; g++) {
    const a = mono48.readInt16LE(g * 6);
    const b = mono48.readInt16LE(g * 6 + 2);
    const c = mono48.readInt16LE(g * 6 + 4);
    out.writeInt16LE(Math.round((a + b + c) / 3), g * 2);
  }
  return out;
}

/** Discord's 48 kHz stereo → the pipeline's 16 kHz mono. */
export function discordPcmToPipelinePcm(stereo48: Buffer): Buffer {
  return decimate48kTo16k(downmixStereoToMono(stereo48));
}
```

- [x] **Step 4: Export it**

Append to `packages/shared/src/index.ts`:
```ts
export * from './pcm.js';
```

- [x] **Step 5: Run the tests to verify they pass**

Run: `pnpm vitest run packages/shared`
Expected: PASS — 23 tests

- [x] **Step 6: Commit**

```bash
git add packages/shared
git commit -m "feat: PCM downmix and decimation for Discord audio"
```

---

### Task 3: Voice activity gate

Streaming every silent frame to Deepgram wastes quota and adds nothing. A simple RMS gate with hangover keeps speech and drops silence, and it is a pure decision function so it can be tested exhaustively.

**Files:**
- Create: `apps/ingest-worker/src/audio/vad.ts`
- Test: `apps/ingest-worker/test/vad.test.ts`

**Interfaces:**
- Consumes: nothing.
- Produces: `rms(pcm: Buffer): number`, and `createVadGate(opts?: { thresholdRms?: number; hangoverMs?: number }): (chunk: Buffer, chunkMs: number) => boolean` — returns `true` when the chunk should be forwarded. Defaults: `thresholdRms: 500`, `hangoverMs: 600`.

- [x] **Step 1: Write the failing test**

`apps/ingest-worker/test/vad.test.ts`:
```ts
import { describe, it, expect } from 'vitest';
import { rms, createVadGate } from '../src/audio/vad.js';

function tone(sampleCount: number, amplitude: number): Buffer {
  const b = Buffer.alloc(sampleCount * 2);
  for (let i = 0; i < sampleCount; i++) b.writeInt16LE(amplitude, i * 2);
  return b;
}

const silence = (n: number) => tone(n, 0);
const speech = (n: number) => tone(n, 4000);

describe('rms', () => {
  it('is zero for digital silence', () => {
    expect(rms(silence(160))).toBe(0);
  });

  it('equals the amplitude of a constant signal', () => {
    expect(Math.round(rms(tone(160, 1000)))).toBe(1000);
  });

  it('is zero for an empty buffer rather than NaN', () => {
    expect(rms(Buffer.alloc(0))).toBe(0);
  });
});

describe('createVadGate', () => {
  it('drops silence before any speech is seen', () => {
    const gate = createVadGate();
    expect(gate(silence(320), 20)).toBe(false);
  });

  it('passes speech above the threshold', () => {
    const gate = createVadGate();
    expect(gate(speech(320), 20)).toBe(true);
  });

  it('keeps passing during the hangover after speech stops', () => {
    const gate = createVadGate({ hangoverMs: 100 });
    expect(gate(speech(320), 20)).toBe(true);
    // 4 x 20ms = 80ms of silence, still inside the 100ms hangover
    for (let i = 0; i < 4; i++) expect(gate(silence(320), 20)).toBe(true);
  });

  it('closes once the hangover expires', () => {
    const gate = createVadGate({ hangoverMs: 100 });
    gate(speech(320), 20);
    for (let i = 0; i < 5; i++) gate(silence(320), 20); // 100ms consumed
    expect(gate(silence(320), 20)).toBe(false);
  });

  it('reopens the hangover on new speech', () => {
    const gate = createVadGate({ hangoverMs: 100 });
    gate(speech(320), 20);
    gate(silence(320), 20);
    expect(gate(speech(320), 20)).toBe(true);
    for (let i = 0; i < 4; i++) expect(gate(silence(320), 20)).toBe(true);
  });

  it('honours a custom threshold', () => {
    const gate = createVadGate({ thresholdRms: 5000 });
    expect(gate(speech(320), 20)).toBe(false); // 4000 < 5000
  });
});
```

- [x] **Step 2: Run the test to verify it fails**

Run: `pnpm vitest run apps/ingest-worker/test/vad.test.ts`
Expected: FAIL — `Cannot find module '../src/audio/vad.js'`

- [x] **Step 3: Write the implementation**

`apps/ingest-worker/src/audio/vad.ts`:
```ts
export interface VadOptions {
  /** Root-mean-square amplitude above which a chunk counts as speech. */
  thresholdRms?: number;
  /** How long to keep the gate open after the last speech chunk. */
  hangoverMs?: number;
}

export function rms(pcm: Buffer): number {
  const n = Math.floor(pcm.length / 2);
  if (n === 0) return 0;
  let sum = 0;
  for (let i = 0; i < n; i++) {
    const s = pcm.readInt16LE(i * 2);
    sum += s * s;
  }
  return Math.sqrt(sum / n);
}

/**
 * Returns a stateful predicate: true when the chunk should be forwarded.
 * The hangover keeps the gate open briefly after speech so trailing consonants
 * and short pauses mid-sentence are not clipped.
 */
export function createVadGate(opts: VadOptions = {}): (chunk: Buffer, chunkMs: number) => boolean {
  const threshold = opts.thresholdRms ?? 500;
  const hangoverMs = opts.hangoverMs ?? 600;
  let remainingHangoverMs = 0;

  return (chunk, chunkMs) => {
    if (rms(chunk) >= threshold) {
      remainingHangoverMs = hangoverMs;
      return true;
    }
    if (remainingHangoverMs > 0) {
      remainingHangoverMs -= chunkMs;
      return true;
    }
    return false;
  };
}
```

- [x] **Step 4: Run the tests to verify they pass**

Run: `pnpm vitest run apps/ingest-worker/test/vad.test.ts`
Expected: PASS — 10 tests

- [x] **Step 5: Commit**

```bash
git add apps/ingest-worker
git commit -m "feat: RMS voice activity gate with hangover"
```

---

### Task 4: Deepgram protocol schemas and fake server

The fake server is the reason this phase needs no credentials. It speaks Deepgram's real `Results` message shape over a local `ws` server, so `DeepgramTranscriber` is exercised against the actual protocol.

**Files:**
- Create: `apps/ingest-worker/src/transcribers/deepgram-protocol.ts`
- Create: `apps/ingest-worker/test/fakes/deepgram-server.ts`
- Test: `apps/ingest-worker/test/deepgram-protocol.test.ts`

**Interfaces:**
- Consumes: nothing.
- Produces:
  - `DeepgramResultsSchema` (Zod) and `type DeepgramResults`, plus `parseDeepgramMessage(raw: string): DeepgramResults | null` from `deepgram-protocol.ts`
  - `startFakeDeepgram(): Promise<FakeDeepgram>` from the test fake, where
    `interface FakeDeepgram { url: string; sockets: number; receivedBytes(): number; lastQuery(): URLSearchParams; lastAuthHeader(): string | undefined; emitTranscript(o: { transcript: string; isFinal: boolean; speechFinal?: boolean }): void; close(): Promise<void> }`

- [x] **Step 1: Write the failing test**

`apps/ingest-worker/test/deepgram-protocol.test.ts`:
```ts
import { describe, it, expect } from 'vitest';
import { parseDeepgramMessage } from '../src/transcribers/deepgram-protocol.js';

const results = (transcript: string, isFinal: boolean, speechFinal: boolean) =>
  JSON.stringify({
    type: 'Results',
    is_final: isFinal,
    speech_final: speechFinal,
    channel: { alternatives: [{ transcript, confidence: 0.98 }] },
  });

describe('parseDeepgramMessage', () => {
  it('parses a Results message', () => {
    const m = parseDeepgramMessage(results('payment-svc is throwing ERR_5011', true, true));
    expect(m).not.toBeNull();
    expect(m!.channel.alternatives[0]!.transcript).toBe('payment-svc is throwing ERR_5011');
    expect(m!.is_final).toBe(true);
    expect(m!.speech_final).toBe(true);
  });

  it('returns null for non-Results messages such as Metadata', () => {
    expect(parseDeepgramMessage(JSON.stringify({ type: 'Metadata', request_id: 'x' }))).toBeNull();
  });

  it('returns null for malformed JSON rather than throwing', () => {
    expect(parseDeepgramMessage('{not json')).toBeNull();
  });

  it('returns null when alternatives are missing', () => {
    expect(
      parseDeepgramMessage(JSON.stringify({ type: 'Results', is_final: true, channel: {} })),
    ).toBeNull();
  });

  it('defaults speech_final to false when absent', () => {
    const m = parseDeepgramMessage(
      JSON.stringify({
        type: 'Results',
        is_final: false,
        channel: { alternatives: [{ transcript: 'partial' }] },
      }),
    );
    expect(m!.speech_final).toBe(false);
  });
});
```

- [x] **Step 2: Run the test to verify it fails**

Run: `pnpm vitest run apps/ingest-worker/test/deepgram-protocol.test.ts`
Expected: FAIL — `Cannot find module '../src/transcribers/deepgram-protocol.js'`

- [x] **Step 3: Add dependencies**

```bash
cd apps/ingest-worker
pnpm add ws
pnpm add -D @types/ws
cd ../..
pnpm install
```

- [x] **Step 4: Write the protocol module**

`apps/ingest-worker/src/transcribers/deepgram-protocol.ts`:
```ts
import { z } from 'zod';

export const DeepgramResultsSchema = z.object({
  type: z.literal('Results'),
  is_final: z.boolean(),
  speech_final: z.boolean().default(false),
  channel: z.object({
    alternatives: z
      .array(z.object({ transcript: z.string(), confidence: z.number().optional() }))
      .min(1),
  }),
});
export type DeepgramResults = z.infer<typeof DeepgramResultsSchema>;

/**
 * Returns null for anything that is not a well-formed Results frame — Metadata,
 * SpeechStarted, UtteranceEnd, and malformed payloads are all uninteresting here,
 * and a bad frame must never take the connection down.
 */
export function parseDeepgramMessage(raw: string): DeepgramResults | null {
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    return null;
  }
  const parsed = DeepgramResultsSchema.safeParse(json);
  return parsed.success ? parsed.data : null;
}
```

Add `zod` to `apps/ingest-worker/package.json` dependencies (`"zod": "3.23.8"`) and run `pnpm install`.

- [x] **Step 5: Write the fake server**

`apps/ingest-worker/test/fakes/deepgram-server.ts`:
```ts
import { WebSocketServer, type WebSocket } from 'ws';
import type { AddressInfo } from 'node:net';

export interface FakeDeepgram {
  url: string;
  /** Number of sockets opened so far — one per speaker. */
  readonly sockets: number;
  receivedBytes(): number;
  lastQuery(): URLSearchParams;
  lastAuthHeader(): string | undefined;
  emitTranscript(o: { transcript: string; isFinal: boolean; speechFinal?: boolean }): void;
  close(): Promise<void>;
}

/** A local WebSocket server that speaks Deepgram's Results message shape. */
export async function startFakeDeepgram(): Promise<FakeDeepgram> {
  const wss = new WebSocketServer({ port: 0 });
  const clients: WebSocket[] = [];
  let bytes = 0;
  let query = new URLSearchParams();
  let auth: string | undefined;

  wss.on('connection', (socket, req) => {
    clients.push(socket);
    query = new URLSearchParams((req.url ?? '').split('?')[1] ?? '');
    auth = req.headers.authorization;
    socket.on('message', (data: Buffer) => {
      bytes += data.length;
    });
  });

  await new Promise<void>((r) => wss.once('listening', r));
  const port = (wss.address() as AddressInfo).port;

  return {
    url: `ws://localhost:${port}`,
    get sockets() {
      return clients.length;
    },
    receivedBytes: () => bytes,
    lastQuery: () => query,
    lastAuthHeader: () => auth,
    emitTranscript({ transcript, isFinal, speechFinal = isFinal }) {
      const frame = JSON.stringify({
        type: 'Results',
        is_final: isFinal,
        speech_final: speechFinal,
        channel: { alternatives: [{ transcript, confidence: 0.97 }] },
      });
      for (const c of clients) c.send(frame);
    },
    async close() {
      for (const c of clients) c.terminate();
      await new Promise<void>((r) => wss.close(() => r()));
    },
  };
}
```

- [x] **Step 6: Run the tests to verify they pass**

Run: `pnpm vitest run apps/ingest-worker/test/deepgram-protocol.test.ts`
Expected: PASS — 5 tests

- [x] **Step 7: Commit**

```bash
git add apps/ingest-worker
git commit -m "feat: Deepgram protocol schemas and fake server harness"
```

---

### Task 5: Keyterm dictionary

Deepgram accepts vocabulary boosts that materially improve recognition of service names and error codes — the exact terms the spec's technical-term recall metric measures.

**Files:**
- Create: `apps/ingest-worker/src/transcribers/keyterms.ts`
- Create: `fixtures/keyterms.json`
- Test: `apps/ingest-worker/test/keyterms.test.ts`

**Interfaces:**
- Consumes: nothing.
- Produces: `loadKeyterms(path?: string): Promise<string[]>` and `keytermParams(terms: string[]): string[]` — the latter returns repeated `keyterm=<value>` query pairs, capped at 100 terms.

- [x] **Step 1: Write the failing test**

`apps/ingest-worker/test/keyterms.test.ts`:
```ts
import { describe, it, expect } from 'vitest';
import { writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { loadKeyterms, keytermParams } from '../src/transcribers/keyterms.js';

describe('loadKeyterms', () => {
  it('loads a term list from JSON', async () => {
    const p = join(tmpdir(), 'ct-keyterms.json');
    await writeFile(p, JSON.stringify(['kubectl', 'pgbouncer']));
    expect(await loadKeyterms(p)).toEqual(['kubectl', 'pgbouncer']);
    await rm(p, { force: true });
  });

  it('returns an empty list when the file is absent rather than throwing', async () => {
    expect(await loadKeyterms(join(tmpdir(), 'ct-does-not-exist.json'))).toEqual([]);
  });

  it('loads the committed default fixture', async () => {
    const terms = await loadKeyterms();
    expect(terms).toContain('kubectl');
    expect(terms.length).toBeGreaterThan(10);
  });
});

describe('keytermParams', () => {
  it('produces one keyterm pair per term', () => {
    expect(keytermParams(['kubectl', 'ERR_5011'])).toEqual([
      'keyterm=kubectl',
      'keyterm=ERR_5011',
    ]);
  });

  it('url-encodes terms containing separators', () => {
    expect(keytermParams(['auth svc/v2'])).toEqual(['keyterm=auth%20svc%2Fv2']);
  });

  it('caps at 100 terms', () => {
    const many = Array.from({ length: 150 }, (_, i) => `term${i}`);
    expect(keytermParams(many)).toHaveLength(100);
  });

  it('returns an empty array for no terms', () => {
    expect(keytermParams([])).toEqual([]);
  });
});
```

- [x] **Step 2: Run the test to verify it fails**

Run: `pnpm vitest run apps/ingest-worker/test/keyterms.test.ts`
Expected: FAIL — `Cannot find module '../src/transcribers/keyterms.js'`

- [x] **Step 3: Write the fixture**

`fixtures/keyterms.json`:
```json
[
  "kubectl", "pgbouncer", "nginx", "systemd", "journalctl", "grafana",
  "prometheus", "opentelemetry", "postgres", "pg-primary", "pg-replica",
  "redis", "kafka", "envoy", "istio", "helm", "terraform",
  "payment-svc", "auth-service", "api-gateway", "checkout-svc", "notify-svc",
  "ERR_5011", "SQLSTATE", "ECONNREFUSED", "ETIMEDOUT", "OOMKilled",
  "CrashLoopBackOff", "ImagePullBackOff", "502", "503", "504",
  "connection pool", "circuit breaker", "backpressure", "rollback",
  "canary", "blue-green", "feature flag", "rate limit", "cold start"
]
```

- [x] **Step 4: Write the implementation**

`apps/ingest-worker/src/transcribers/keyterms.ts`:
```ts
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

/** Deepgram rejects excessive boosts; 100 is a safe ceiling. */
const MAX_TERMS = 100;

const here = dirname(fileURLToPath(import.meta.url));
const DEFAULT_PATH = join(here, '..', '..', '..', '..', 'fixtures', 'keyterms.json');

/** Missing or unreadable files yield an empty list — boosts are an optimisation, not a requirement. */
export async function loadKeyterms(path: string = DEFAULT_PATH): Promise<string[]> {
  try {
    const parsed: unknown = JSON.parse(await readFile(path, 'utf8'));
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((t): t is string => typeof t === 'string');
  } catch {
    return [];
  }
}

export function keytermParams(terms: string[]): string[] {
  return terms.slice(0, MAX_TERMS).map((t) => `keyterm=${encodeURIComponent(t)}`);
}
```

- [x] **Step 5: Run the tests to verify they pass**

Run: `pnpm vitest run apps/ingest-worker/test/keyterms.test.ts`
Expected: PASS — 7 tests

- [x] **Step 6: Commit**

```bash
git add apps/ingest-worker fixtures/keyterms.json
git commit -m "feat: technical keyterm dictionary for ASR boosting"
```

---

### Task 6: DeepgramTranscriber

**Files:**
- Create: `apps/ingest-worker/src/transcribers/deepgram.ts`
- Test: `apps/ingest-worker/test/deepgram.test.ts`

**Interfaces:**
- Consumes: `AudioTranscriber`, `PcmChunk`, `TranscriptSegment`, `AsyncQueue` from `@clausetrace/shared`; `parseDeepgramMessage` from `deepgram-protocol.js`; `keytermParams` from `keyterms.js`.
- Produces: `class DeepgramTranscriber implements AudioTranscriber`, constructed as
  `new DeepgramTranscriber({ apiKey: string; baseUrl?: string; keyterms?: string[]; model?: string })`.

- [x] **Step 1: Write the failing test**

`apps/ingest-worker/test/deepgram.test.ts`:
```ts
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { AsyncQueue, BYTES_PER_MS, type PcmChunk, type TranscriptSegment } from '@clausetrace/shared';
import { DeepgramTranscriber } from '../src/transcribers/deepgram.js';
import { startFakeDeepgram, type FakeDeepgram } from './fakes/deepgram-server.js';

const incidentId = '3f8a1c2e-0000-4000-8000-000000000020';
let fake: FakeDeepgram;

beforeEach(async () => {
  fake = await startFakeDeepgram();
});
afterEach(async () => {
  await fake.close();
});

const chunk = (speaker: string | null): PcmChunk => ({
  incidentId,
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

describe('DeepgramTranscriber', () => {
  it('opens one connection per distinct speaker', async () => {
    const input = new AsyncQueue<PcmChunk>();
    const out = transcriber().stream(input);
    const collected = take(out, 1);

    input.push(chunk('Priya'));
    input.push(chunk('Dev'));
    input.push(chunk('Priya'));
    await new Promise((r) => setTimeout(r, 300));
    expect(fake.sockets).toBe(2);

    fake.emitTranscript({ transcript: 'hello', isFinal: true });
    await collected;
    input.close();
  });

  it('sends the api key as an Authorization Token header', async () => {
    const input = new AsyncQueue<PcmChunk>();
    const out = transcriber().stream(input);
    const collected = take(out, 1);
    input.push(chunk('Priya'));
    await new Promise((r) => setTimeout(r, 300));
    expect(fake.lastAuthHeader()).toBe('Token test-key');
    fake.emitTranscript({ transcript: 'x', isFinal: true });
    await collected;
    input.close();
  });

  it('requests 16 kHz linear16 mono and passes keyterms', async () => {
    const input = new AsyncQueue<PcmChunk>();
    const out = transcriber(['kubectl']).stream(input);
    const collected = take(out, 1);
    input.push(chunk('Priya'));
    await new Promise((r) => setTimeout(r, 300));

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
    const out = transcriber().stream(input);
    const collected = take(out, 1);
    input.push(chunk('Priya'));
    input.push(chunk('Priya'));
    await new Promise((r) => setTimeout(r, 300));
    expect(fake.receivedBytes()).toBe(2 * 20 * BYTES_PER_MS);
    fake.emitTranscript({ transcript: 'x', isFinal: true });
    await collected;
    input.close();
  });

  it('emits interim then final with the SAME externalId', async () => {
    const input = new AsyncQueue<PcmChunk>();
    const out = transcriber().stream(input);
    const collected = take(out, 2);
    input.push(chunk('Priya'));
    await new Promise((r) => setTimeout(r, 300));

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
    const out = transcriber().stream(input);
    const collected = take(out, 2);
    input.push(chunk('Priya'));
    await new Promise((r) => setTimeout(r, 300));

    fake.emitTranscript({ transcript: 'first', isFinal: true, speechFinal: true });
    fake.emitTranscript({ transcript: 'second', isFinal: true, speechFinal: true });

    const segs = await collected;
    expect(segs[0]!.externalId).not.toBe(segs[1]!.externalId);
    input.close();
  });

  it('tags segments with the speaker and incident id', async () => {
    const input = new AsyncQueue<PcmChunk>();
    const out = transcriber().stream(input);
    const collected = take(out, 1);
    input.push(chunk('Priya'));
    await new Promise((r) => setTimeout(r, 300));
    fake.emitTranscript({ transcript: 'hello', isFinal: true });
    const segs = await collected;
    expect(segs[0]!.speaker).toBe('Priya');
    expect(segs[0]!.incidentId).toBe(incidentId);
    input.close();
  });

  it('drops empty transcripts rather than emitting blank segments', async () => {
    const input = new AsyncQueue<PcmChunk>();
    const out = transcriber().stream(input);
    const collected = take(out, 1);
    input.push(chunk('Priya'));
    await new Promise((r) => setTimeout(r, 300));
    fake.emitTranscript({ transcript: '   ', isFinal: true });
    fake.emitTranscript({ transcript: 'real text', isFinal: true });
    const segs = await collected;
    expect(segs[0]!.text).toBe('real text');
    input.close();
  });
});
```

- [x] **Step 2: Run the test to verify it fails**

Run: `pnpm vitest run apps/ingest-worker/test/deepgram.test.ts`
Expected: FAIL — `Cannot find module '../src/transcribers/deepgram.js'`

- [x] **Step 3: Write the implementation**

`apps/ingest-worker/src/transcribers/deepgram.ts`:
```ts
import WebSocket from 'ws';
import {
  AsyncQueue,
  type AudioTranscriber,
  type PcmChunk,
  type TranscriptSegment,
} from '@clausetrace/shared';
import { parseDeepgramMessage } from './deepgram-protocol.js';
import { keytermParams } from './keyterms.js';

export interface DeepgramOptions {
  apiKey: string;
  /** Override for tests. Defaults to Deepgram's production endpoint. */
  baseUrl?: string;
  keyterms?: string[];
  model?: string;
}

interface SpeakerConnection {
  socket: WebSocket;
  ready: Promise<void>;
  /** Bumped on speech_final so the next utterance gets a fresh externalId. */
  utterance: number;
}

const SPEAKER_UNKNOWN = 'unknown';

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
    const connections = new Map<string, SpeakerConnection>();

    const connect = (speaker: string, incidentId: string): SpeakerConnection => {
      const socket = new WebSocket(this.url(), {
        headers: { Authorization: `Token ${this.opts.apiKey}` },
      });
      const conn: SpeakerConnection = {
        socket,
        utterance: 0,
        ready: new Promise<void>((resolve, reject) => {
          socket.once('open', () => resolve());
          socket.once('error', reject);
        }),
      };

      socket.on('message', (raw: Buffer) => {
        const msg = parseDeepgramMessage(raw.toString('utf8'));
        if (msg === null) return;

        const text = msg.channel.alternatives[0]!.transcript.trim();
        if (text === '') return; // Deepgram emits empty interims during silence.

        out.push({
          incidentId,
          externalId: `${speaker}:${conn.utterance}`,
          speaker: speaker === SPEAKER_UNKNOWN ? null : speaker,
          text,
          isFinal: msg.is_final,
          ts: new Date().toISOString(),
        });

        if (msg.speech_final) conn.utterance++;
      });

      socket.on('error', (err) => out.fail(err));
      return conn;
    };

    const closeAll = (): void => {
      for (const conn of connections.values()) {
        if (conn.socket.readyState === WebSocket.OPEN) {
          // CloseStream tells Deepgram to flush pending audio before hanging up.
          conn.socket.send(JSON.stringify({ type: 'CloseStream' }));
          conn.socket.close();
        }
      }
    };

    // The input loop MUST run concurrently with consumption of `out`. If the
    // generator awaited the loop before yielding, no segment would ever surface
    // — the loop only ends when the caller stops sending audio.
    const pump = (async () => {
      try {
        for await (const chunk of chunks) {
          const speaker = chunk.speaker ?? SPEAKER_UNKNOWN;
          let conn = connections.get(speaker);
          if (conn === undefined) {
            conn = connect(speaker, chunk.incidentId);
            connections.set(speaker, conn);
          }
          await conn.ready;
          conn.socket.send(Buffer.from(chunk.pcm));
        }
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

- [x] **Step 4: Run the tests to verify they pass**

Run: `pnpm vitest run apps/ingest-worker/test/deepgram.test.ts`
Expected: PASS — 8 tests

- [x] **Step 5: Run the full suite and commit**

```bash
pnpm -r build && pnpm test
git add apps/ingest-worker
git commit -m "feat: DeepgramTranscriber with per-speaker connections"
```

---

### Task 7: Discord ports and DiscordVoiceSource

The Discord client is isolated behind two narrow ports so the source is testable without a token.

**Files:**
- Create: `apps/ingest-worker/src/discord/ports.ts`
- Create: `apps/ingest-worker/src/sources/discord-voice.ts`
- Create: `apps/ingest-worker/test/fakes/discord.ts`
- Test: `apps/ingest-worker/test/discord-voice.test.ts`

**Interfaces:**
- Consumes: `AudioSource`, `PcmChunk`, `AsyncQueue`, `discordPcmToPipelinePcm`, `BYTES_PER_MS` from `@clausetrace/shared`; `createVadGate` from `../audio/vad.js`.
- Produces:
  - From `ports.ts`: `interface SpeakerAudio { userId: string; displayName: string; pcm: AsyncIterable<Buffer> }`, `interface VoiceReceiverPort { join(channelId: string): Promise<void>; leave(): Promise<void>; speakers(): AsyncIterable<SpeakerAudio> }`, `interface AnnouncerPort { announce(channelId: string, text: string): Promise<string> }`
  - From `discord-voice.ts`: `class DiscordVoiceSource implements AudioSource`, constructed as `new DiscordVoiceSource({ receiver: VoiceReceiverPort; channelId: string; vad?: boolean })`; and `const CONSENT_TEXT = '🔴 ClauseTrace is recording and transcribing this channel.'`

- [x] **Step 1: Write the failing test**

`apps/ingest-worker/test/discord-voice.test.ts`:
```ts
import { describe, it, expect } from 'vitest';
import { BYTES_PER_MS, type PcmChunk } from '@clausetrace/shared';
import { DiscordVoiceSource } from '../src/sources/discord-voice.js';
import { FakeVoiceReceiver, stereo48 } from './fakes/discord.js';

const incidentId = '3f8a1c2e-0000-4000-8000-000000000021';

async function take(src: AsyncIterable<PcmChunk>, n: number): Promise<PcmChunk[]> {
  const out: PcmChunk[] = [];
  for await (const c of src) {
    out.push(c);
    if (out.length === n) break;
  }
  return out;
}

describe('DiscordVoiceSource', () => {
  it('joins the configured channel before yielding audio', async () => {
    const receiver = new FakeVoiceReceiver();
    const src = new DiscordVoiceSource({ receiver, channelId: 'chan-1', vad: false });
    const collected = take(src.subscribe(incidentId), 1);
    await new Promise((r) => setTimeout(r, 50));
    expect(receiver.joined).toBe('chan-1');
    receiver.speak('u1', 'Priya', stereo48(20, 4000));
    await collected;
    receiver.end();
  });

  it('converts 48 kHz stereo to 16 kHz mono at 32 bytes per ms', async () => {
    const receiver = new FakeVoiceReceiver();
    const src = new DiscordVoiceSource({ receiver, channelId: 'c', vad: false });
    const collected = take(src.subscribe(incidentId), 1);
    await new Promise((r) => setTimeout(r, 50));
    receiver.speak('u1', 'Priya', stereo48(20, 4000)); // 20 ms
    const [chunk] = await collected;
    expect(chunk!.pcm.byteLength).toBe(20 * BYTES_PER_MS); // 640
    receiver.end();
  });

  it('labels each chunk with the speaker display name', async () => {
    const receiver = new FakeVoiceReceiver();
    const src = new DiscordVoiceSource({ receiver, channelId: 'c', vad: false });
    const collected = take(src.subscribe(incidentId), 1);
    await new Promise((r) => setTimeout(r, 50));
    receiver.speak('u1', 'Priya', stereo48(20, 4000));
    const [chunk] = await collected;
    expect(chunk!.speaker).toBe('Priya');
    expect(chunk!.incidentId).toBe(incidentId);
    receiver.end();
  });

  it('interleaves audio from multiple concurrent speakers', async () => {
    const receiver = new FakeVoiceReceiver();
    const src = new DiscordVoiceSource({ receiver, channelId: 'c', vad: false });
    const collected = take(src.subscribe(incidentId), 2);
    await new Promise((r) => setTimeout(r, 50));
    receiver.speak('u1', 'Priya', stereo48(20, 4000));
    receiver.speak('u2', 'Dev', stereo48(20, 4000));
    const chunks = await collected;
    expect(new Set(chunks.map((c) => c.speaker))).toEqual(new Set(['Priya', 'Dev']));
    receiver.end();
  });

  it('drops silent chunks when the vad gate is enabled', async () => {
    const receiver = new FakeVoiceReceiver();
    const src = new DiscordVoiceSource({ receiver, channelId: 'c', vad: true });
    const collected = take(src.subscribe(incidentId), 1);
    await new Promise((r) => setTimeout(r, 50));
    receiver.speak('u1', 'Priya', stereo48(20, 0)); // silence — must be dropped
    receiver.speak('u1', 'Priya', stereo48(20, 6000)); // speech — must pass
    const [chunk] = await collected;
    // If silence had passed, the first chunk would be all zeros.
    expect(Buffer.from(chunk!.pcm).readInt16LE(0)).not.toBe(0);
    receiver.end();
  });

  it('leaves the channel when iteration ends', async () => {
    const receiver = new FakeVoiceReceiver();
    const src = new DiscordVoiceSource({ receiver, channelId: 'c', vad: false });
    const collected = take(src.subscribe(incidentId), 1);
    await new Promise((r) => setTimeout(r, 50));
    receiver.speak('u1', 'Priya', stereo48(20, 4000));
    await collected;
    receiver.end();
    await new Promise((r) => setTimeout(r, 50));
    expect(receiver.left).toBe(true);
  });
});
```

- [x] **Step 2: Write the fakes**

`apps/ingest-worker/test/fakes/discord.ts`:
```ts
import { AsyncQueue } from '@clausetrace/shared';
import type { SpeakerAudio, VoiceReceiverPort, AnnouncerPort } from '../../src/discord/ports.js';

/** Builds `ms` of 48 kHz 16-bit stereo at a constant amplitude. */
export function stereo48(ms: number, amplitude: number): Buffer {
  const frames = (48_000 * ms) / 1000;
  const b = Buffer.alloc(frames * 4); // 2 channels * 2 bytes
  for (let i = 0; i < frames; i++) {
    b.writeInt16LE(amplitude, i * 4);
    b.writeInt16LE(amplitude, i * 4 + 2);
  }
  return b;
}

export class FakeVoiceReceiver implements VoiceReceiverPort {
  joined: string | null = null;
  left = false;
  private readonly out = new AsyncQueue<SpeakerAudio>();
  private readonly streams = new Map<string, AsyncQueue<Buffer>>();

  async join(channelId: string): Promise<void> {
    this.joined = channelId;
  }

  async leave(): Promise<void> {
    this.left = true;
  }

  speakers(): AsyncIterable<SpeakerAudio> {
    return this.out;
  }

  /** Simulates a user speaking; opens their stream on first call. */
  speak(userId: string, displayName: string, pcm: Buffer): void {
    let q = this.streams.get(userId);
    if (q === undefined) {
      q = new AsyncQueue<Buffer>();
      this.streams.set(userId, q);
      this.out.push({ userId, displayName, pcm: q });
    }
    q.push(pcm);
  }

  end(): void {
    for (const q of this.streams.values()) q.close();
    this.out.close();
  }
}

export class FakeAnnouncer implements AnnouncerPort {
  readonly announced: Array<{ channelId: string; text: string }> = [];
  private n = 0;

  async announce(channelId: string, text: string): Promise<string> {
    this.announced.push({ channelId, text });
    this.n++;
    return `msg-${this.n}`;
  }
}
```

- [x] **Step 3: Run the test to verify it fails**

Run: `pnpm vitest run apps/ingest-worker/test/discord-voice.test.ts`
Expected: FAIL — `Cannot find module '../../src/discord/ports.js'`

- [x] **Step 4: Write the ports**

`apps/ingest-worker/src/discord/ports.ts`:
```ts
export interface SpeakerAudio {
  userId: string;
  displayName: string;
  /** 48 kHz 16-bit stereo PCM, as Discord delivers it after Opus decode. */
  pcm: AsyncIterable<Buffer>;
}

export interface VoiceReceiverPort {
  join(channelId: string): Promise<void>;
  leave(): Promise<void>;
  /** Yields once per speaker, when they first transmit. */
  speakers(): AsyncIterable<SpeakerAudio>;
}

export interface AnnouncerPort {
  /** Posts a text message to a channel; returns the message id. */
  announce(channelId: string, text: string): Promise<string>;
}
```

- [x] **Step 5: Write the source**

`apps/ingest-worker/src/sources/discord-voice.ts`:
```ts
import {
  AsyncQueue,
  BYTES_PER_MS,
  discordPcmToPipelinePcm,
  type AudioSource,
  type PcmChunk,
} from '@clausetrace/shared';
import { createVadGate } from '../audio/vad.js';
import type { VoiceReceiverPort } from '../discord/ports.js';

export const CONSENT_TEXT = '🔴 ClauseTrace is recording and transcribing this channel.';

export interface DiscordVoiceOptions {
  receiver: VoiceReceiverPort;
  channelId: string;
  /** Enable the RMS silence gate. Default true. */
  vad?: boolean;
}

export class DiscordVoiceSource implements AudioSource {
  constructor(private readonly opts: DiscordVoiceOptions) {}

  async *subscribe(incidentId: string): AsyncIterable<PcmChunk> {
    const out = new AsyncQueue<PcmChunk>();
    const useVad = this.opts.vad ?? true;

    const pump = (async () => {
      try {
        await this.opts.receiver.join(this.opts.channelId);

        const perSpeaker: Array<Promise<void>> = [];
        for await (const speaker of this.opts.receiver.speakers()) {
          // Each speaker gets its own gate: one person's silence must not
          // close the gate on someone who is still talking.
          const gate = createVadGate();
          perSpeaker.push(
            (async () => {
              for await (const stereo of speaker.pcm) {
                const pcm = discordPcmToPipelinePcm(stereo);
                if (pcm.length === 0) continue;
                const chunkMs = pcm.length / BYTES_PER_MS;
                if (useVad && !gate(pcm, chunkMs)) continue;
                out.push({
                  incidentId,
                  speaker: speaker.displayName,
                  pcm: new Uint8Array(pcm),
                  ts: new Date().toISOString(),
                });
              }
            })(),
          );
        }
        await Promise.all(perSpeaker);
      } catch (err) {
        out.fail(err);
      } finally {
        out.close();
      }
    })();

    try {
      yield* out;
    } finally {
      // Leave immediately, but do NOT await the pump: it is blocked on
      // receiver.speakers(), which may never close if the caller stopped
      // consuming first. Awaiting here would deadlock.
      await this.opts.receiver.leave();
      void pump.catch(() => undefined);
    }
  }
}
```

- [x] **Step 6: Run the tests to verify they pass**

Run: `pnpm vitest run apps/ingest-worker/test/discord-voice.test.ts`
Expected: PASS — 6 tests

- [x] **Step 7: Commit**

```bash
git add apps/ingest-worker
git commit -m "feat: DiscordVoiceSource over faked voice receiver port"
```

---

### Task 8: Incident channel and close endpoint

The bot needs to know which voice channel to join, and closing an incident must stop capture and record MTTR.

**Files:**
- Create: `db/migrations/002_ingestion.sql`
- Modify: `apps/api/src/db/incidents.ts`
- Modify: `apps/api/src/server.ts`
- Test: `apps/api/test/db/incidents.test.ts`, `apps/api/test/close-endpoint.test.ts`

**Interfaces:**
- Consumes: `createPool`, `runMigrations`, `createOrg`, `createIncident` from Phase 1.
- Produces:
  - `createIncident(pool, { orgId, title, severity, channelId? }): Promise<string>` — **extended** with optional `channelId`
  - `IncidentRow` gains `channelId: string | null` and `closedAt: string | null`
  - `setConsentMessageId(pool, incidentId, messageId): Promise<void>`
  - `closeIncident(pool, incidentId): Promise<{ mttrSeconds: number } | null>` — sets `state='RESOLVED'`, `closed_at=now()`, computes `mttr_seconds`; returns `null` if the incident does not exist or is already closed
  - `POST /api/incidents/:id/close` → `200 { id, state: 'RESOLVED', mttrSeconds }`, or `404 { error: 'not_found' }`, or `409 { error: 'already_closed' }`

- [x] **Step 1: Write the migration**

`db/migrations/002_ingestion.sql`:
```sql
alter table incidents add column if not exists channel_id text;
```

- [x] **Step 2: Write the failing tests**

`apps/api/test/db/incidents.test.ts`:
```ts
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Pool } from 'pg';
import { createPool } from '../../src/db/pool.js';
import { runMigrations } from '../../src/db/migrate.js';
import {
  createOrg,
  createIncident,
  getIncident,
  setConsentMessageId,
  closeIncident,
} from '../../src/db/incidents.js';

let pool: Pool;
let orgId: string;

beforeAll(async () => {
  pool = createPool();
  await runMigrations(pool);
  orgId = await createOrg(pool, 'incidents-org');
});
afterAll(async () => {
  await pool.end();
});

describe('createIncident', () => {
  it('stores the voice channel id when supplied', async () => {
    const id = await createIncident(pool, {
      orgId, title: 'With channel', severity: 'SEV-1', channelId: 'chan-42',
    });
    expect((await getIncident(pool, id))!.channelId).toBe('chan-42');
  });

  it('leaves channelId null when omitted', async () => {
    const id = await createIncident(pool, { orgId, title: 'No channel', severity: 'SEV-3' });
    expect((await getIncident(pool, id))!.channelId).toBeNull();
  });
});

describe('setConsentMessageId', () => {
  it('records the consent notice message id', async () => {
    const id = await createIncident(pool, { orgId, title: 'Consent', severity: 'SEV-2' });
    await setConsentMessageId(pool, id, 'msg-99');
    const { rows } = await pool.query('select consent_message_id from incidents where id=$1', [id]);
    expect(rows[0].consent_message_id).toBe('msg-99');
  });
});

describe('closeIncident', () => {
  it('resolves the incident and returns a non-negative mttr', async () => {
    const id = await createIncident(pool, { orgId, title: 'Close me', severity: 'SEV-1' });
    const result = await closeIncident(pool, id);
    expect(result).not.toBeNull();
    expect(result!.mttrSeconds).toBeGreaterThanOrEqual(0);

    const row = await getIncident(pool, id);
    expect(row!.state).toBe('RESOLVED');
    expect(row!.closedAt).not.toBeNull();
  });

  it('returns null when the incident is already closed', async () => {
    const id = await createIncident(pool, { orgId, title: 'Twice', severity: 'SEV-1' });
    await closeIncident(pool, id);
    expect(await closeIncident(pool, id)).toBeNull();
  });

  it('returns null for an unknown incident', async () => {
    expect(await closeIncident(pool, '3f8a1c2e-0000-4000-8000-0000000000cc')).toBeNull();
  });
});
```

`apps/api/test/close-endpoint.test.ts`:
```ts
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import type { Pool } from 'pg';
import { createPool } from '../src/db/pool.js';
import { runMigrations } from '../src/db/migrate.js';
import { createOrg, createIncident } from '../src/db/incidents.js';
import { createServer } from '../src/server.js';

let pool: Pool;
let orgId: string;

beforeAll(async () => {
  pool = createPool();
  await runMigrations(pool);
  orgId = await createOrg(pool, 'close-org');
});
afterAll(async () => {
  await pool.end();
});

describe('POST /api/incidents/:id/close', () => {
  it('closes an open incident', async () => {
    const id = await createIncident(pool, { orgId, title: 'Endpoint close', severity: 'SEV-1' });
    const res = await request(createServer({ pool })).post(`/api/incidents/${id}/close`);
    expect(res.status).toBe(200);
    expect(res.body.state).toBe('RESOLVED');
    expect(typeof res.body.mttrSeconds).toBe('number');
  });

  it('returns 409 when closing twice', async () => {
    const id = await createIncident(pool, { orgId, title: 'Double close', severity: 'SEV-1' });
    const app = createServer({ pool });
    await request(app).post(`/api/incidents/${id}/close`);
    const res = await request(app).post(`/api/incidents/${id}/close`);
    expect(res.status).toBe(409);
    expect(res.body).toEqual({ error: 'already_closed' });
  });

  it('accepts channelId when creating an incident', async () => {
    const res = await request(createServer({ pool }))
      .post('/api/incidents')
      .send({ orgId, title: 'With chan', severity: 'SEV-2', channelId: 'chan-7' });
    expect(res.status).toBe(201);
  });
});
```

- [x] **Step 3: Run the tests to verify they fail**

Run: `pnpm vitest run apps/api/test/db/incidents.test.ts apps/api/test/close-endpoint.test.ts`
Expected: FAIL — `setConsentMessageId` and `closeIncident` are not exported

- [x] **Step 4: Extend the incidents repository**

Replace the body of `apps/api/src/db/incidents.ts` with:
```ts
import type { Pool } from 'pg';
import type { IncidentState } from '@clausetrace/shared';

export interface IncidentRow {
  id: string;
  orgId: string;
  title: string;
  severity: string;
  state: IncidentState;
  channelId: string | null;
  createdAt: string;
  closedAt: string | null;
}

export async function createOrg(pool: Pool, name: string): Promise<string> {
  const { rows } = await pool.query<{ id: string }>(
    'insert into orgs (name) values ($1) returning id',
    [name],
  );
  return rows[0]!.id;
}

export async function createIncident(
  pool: Pool,
  input: { orgId: string; title: string; severity: string; channelId?: string | null },
): Promise<string> {
  const { rows } = await pool.query<{ id: string }>(
    `insert into incidents (org_id, title, severity, channel_id)
     values ($1,$2,$3,$4) returning id`,
    [input.orgId, input.title, input.severity, input.channelId ?? null],
  );
  return rows[0]!.id;
}

export async function getIncident(pool: Pool, id: string): Promise<IncidentRow | null> {
  const { rows } = await pool.query(
    `select id, org_id, title, severity, state, channel_id, created_at, closed_at
       from incidents where id = $1`,
    [id],
  );
  const r = rows[0];
  if (!r) return null;
  return {
    id: r.id,
    orgId: r.org_id,
    title: r.title,
    severity: r.severity,
    state: r.state,
    channelId: r.channel_id,
    createdAt: new Date(r.created_at).toISOString(),
    closedAt: r.closed_at === null ? null : new Date(r.closed_at).toISOString(),
  };
}

export async function setConsentMessageId(
  pool: Pool,
  incidentId: string,
  messageId: string,
): Promise<void> {
  await pool.query('update incidents set consent_message_id = $2 where id = $1', [
    incidentId,
    messageId,
  ]);
}

/**
 * Closes an open incident. The `closed_at is null` guard makes this idempotent-safe:
 * a second call affects no rows and returns null, which the endpoint maps to 409.
 */
export async function closeIncident(
  pool: Pool,
  incidentId: string,
): Promise<{ mttrSeconds: number } | null> {
  const { rows } = await pool.query<{ mttr_seconds: number }>(
    `update incidents
        set state = 'RESOLVED',
            closed_at = now(),
            mttr_seconds = greatest(0, extract(epoch from (now() - created_at))::int)
      where id = $1 and closed_at is null
      returning mttr_seconds`,
    [incidentId],
  );
  const r = rows[0];
  return r ? { mttrSeconds: r.mttr_seconds } : null;
}
```

- [x] **Step 5: Extend the server**

In `apps/api/src/server.ts`, change the import line to:
```ts
import { createIncident, getIncident, closeIncident } from './db/incidents.js';
```

Change `CreateIncidentSchema` to:
```ts
const CreateIncidentSchema = z.object({
  orgId: z.string().uuid(),
  title: z.string().min(1),
  severity: z.string().min(1).default('SEV-3'),
  channelId: z.string().min(1).nullish(),
});
```

Add inside the `if (deps.pool)` block, after the `/consume` route:
```ts
    app.post('/api/incidents/:id/close', (req, res) => {
      const id = req.params.id;
      void (async () => {
        const existing = await getIncident(pool, id);
        if (existing === null) {
          res.status(404).json({ error: 'not_found' });
          return;
        }
        const closed = await closeIncident(pool, id);
        if (closed === null) {
          res.status(409).json({ error: 'already_closed' });
          return;
        }
        deps.onIncidentClosed?.(id, existing.channelId);
        res.json({ id, state: 'RESOLVED', mttrSeconds: closed.mttrSeconds });
      })().catch(() => res.status(500).json({ error: 'close_failed' }));
    });
```

Extend `ServerDeps`:
```ts
export interface ServerDeps {
  pool?: Pool;
  /** Starts (or no-ops on) a stream consumer for this incident. */
  onConsume?: (incidentId: string) => void;
  /** Notified after an incident is created, so ingestion can be provisioned. */
  onIncidentOpened?: (incidentId: string, channelId: string | null) => void;
  /** Notified after an incident is closed, so ingestion can be torn down. */
  onIncidentClosed?: (incidentId: string, channelId: string | null) => void;
}
```

In the `POST /api/incidents` handler, replace the `.then(...)` with:
```ts
      void createIncident(pool, parsed.data)
        .then((id) => {
          deps.onIncidentOpened?.(id, parsed.data.channelId ?? null);
          res.status(201).json({ id });
        })
        .catch(() => res.status(500).json({ error: 'create_failed' }));
```

- [x] **Step 6: Run the tests to verify they pass**

Run: `pnpm vitest run apps/api`
Expected: PASS — all API tests, including 8 new

- [x] **Step 7: Commit**

```bash
git add db apps/api
git commit -m "feat: incident channel id, consent message id, and close endpoint"
```

---

### Task 9: Redis control stream

The API and the ingest worker are separate processes, so "start capturing this incident" cannot be a function call.

**Files:**
- Create: `packages/bus/src/control.ts`
- Modify: `packages/bus/src/index.ts`
- Test: `packages/bus/test/control.test.ts`

**Interfaces:**
- Consumes: `createRedis`, `RedisClient` from the bus.
- Produces: `const CONTROL_STREAM = 'control:ingest'`, `ControlCommandSchema` (Zod) with `type ControlCommand = { type: 'join' | 'leave'; incidentId: string; channelId: string | null }`, `publishControl(redis, cmd): Promise<string>`, and `consumeControl(redis, group, consumer, blockMs, shouldContinue?): AsyncIterable<{ seq: string; command: ControlCommand }>`, plus `ensureControlGroup(redis, group)` and `ackControl(redis, group, seq)`.

- [x] **Step 1: Write the failing test**

`packages/bus/test/control.test.ts`:
```ts
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import {
  createRedis,
  CONTROL_STREAM,
  publishControl,
  ensureControlGroup,
  consumeControl,
  ackControl,
  type RedisClient,
} from '../src/index.js';

let redis: RedisClient;

beforeAll(async () => {
  redis = createRedis();
  await redis.del(CONTROL_STREAM);
});
afterAll(async () => {
  await redis.quit();
});

describe('control stream', () => {
  it('round-trips a join command', async () => {
    await ensureControlGroup(redis, 'g-join');
    const seq = await publishControl(redis, {
      type: 'join', incidentId: '3f8a1c2e-0000-4000-8000-000000000030', channelId: 'chan-1',
    });
    expect(seq).toMatch(/^\d+-\d+$/);

    const consumer = createRedis();
    let stop = false;
    const seen: string[] = [];
    for await (const e of consumeControl(consumer, 'g-join', 'c1', 100, () => !stop)) {
      seen.push(e.command.type);
      await ackControl(redis, 'g-join', e.seq);
      stop = true;
    }
    await consumer.quit();
    expect(seen).toEqual(['join']);
  });

  it('carries a null channelId on leave', async () => {
    await ensureControlGroup(redis, 'g-leave');
    await publishControl(redis, {
      type: 'leave', incidentId: '3f8a1c2e-0000-4000-8000-000000000031', channelId: null,
    });

    const consumer = createRedis();
    let stop = false;
    const cmds: Array<{ type: string; channelId: string | null }> = [];
    for await (const e of consumeControl(consumer, 'g-leave', 'c1', 100, () => !stop)) {
      cmds.push({ type: e.command.type, channelId: e.command.channelId });
      await ackControl(redis, 'g-leave', e.seq);
      stop = true;
    }
    await consumer.quit();
    expect(cmds).toEqual([{ type: 'leave', channelId: null }]);
  });

  it('rejects an unknown command type at publish time', async () => {
    await expect(
      // @ts-expect-error deliberately invalid
      publishControl(redis, { type: 'explode', incidentId: 'x', channelId: null }),
    ).rejects.toThrow();
  });
});
```

- [x] **Step 2: Run the test to verify it fails**

Run: `pnpm vitest run packages/bus/test/control.test.ts`
Expected: FAIL — `CONTROL_STREAM` is not exported

- [x] **Step 3: Write the implementation**

Add `zod` to `packages/bus/package.json` dependencies (`"zod": "3.23.8"`), run `pnpm install`, then create `packages/bus/src/control.ts`:
```ts
import { z } from 'zod';
import type { Redis } from 'ioredis';

export const CONTROL_STREAM = 'control:ingest';

export const ControlCommandSchema = z.object({
  type: z.enum(['join', 'leave']),
  incidentId: z.string().min(1),
  channelId: z.string().nullable(),
});
export type ControlCommand = z.infer<typeof ControlCommandSchema>;

export interface ControlEntry {
  seq: string;
  command: ControlCommand;
}

export async function publishControl(redis: Redis, cmd: ControlCommand): Promise<string> {
  const valid = ControlCommandSchema.parse(cmd);
  const seq = await redis.xadd(CONTROL_STREAM, '*', 'payload', JSON.stringify(valid));
  if (seq === null) throw new Error('xadd returned null');
  return seq;
}

export async function ensureControlGroup(redis: Redis, group: string): Promise<void> {
  try {
    await redis.xgroup('CREATE', CONTROL_STREAM, group, '$', 'MKSTREAM');
  } catch (err) {
    if (!(err instanceof Error) || !err.message.includes('BUSYGROUP')) throw err;
  }
}

export async function ackControl(redis: Redis, group: string, seq: string): Promise<void> {
  await redis.xack(CONTROL_STREAM, group, seq);
}

/** Mirrors consumeGroup's cancellation contract: shouldContinue is checked on every iteration. */
export async function* consumeControl(
  redis: Redis,
  group: string,
  consumer: string,
  blockMs: number,
  shouldContinue: () => boolean = () => true,
): AsyncIterable<ControlEntry> {
  for (;;) {
    if (!shouldContinue()) return;

    const res = (await redis.xreadgroup(
      'GROUP', group, consumer,
      'COUNT', 20,
      'BLOCK', blockMs,
      'STREAMS', CONTROL_STREAM, '>',
    )) as Array<[string, Array<[string, string[]]>]> | null;

    if (res === null) continue;
    for (const [, entries] of res) {
      for (const [seq, fields] of entries) {
        const idx = fields.indexOf('payload');
        const json = idx >= 0 ? fields[idx + 1] : undefined;
        if (json === undefined) continue;
        const parsed = ControlCommandSchema.safeParse(JSON.parse(json));
        // A malformed command must not kill the worker; skip and keep consuming.
        if (!parsed.success) continue;
        yield { seq, command: parsed.data };
        if (!shouldContinue()) return;
      }
    }
  }
}
```

Append to `packages/bus/src/index.ts`:
```ts
export * from './control.js';
```

- [x] **Step 4: Run the tests to verify they pass**

Run: `pnpm vitest run packages/bus`
Expected: PASS — 8 tests

- [x] **Step 5: Commit**

```bash
git add packages/bus
git commit -m "feat: redis control stream for incident lifecycle commands"
```

---

### Task 10: Real Discord adapters and provider factory

**Files:**
- Create: `apps/ingest-worker/src/discord/client.ts`
- Create: `apps/ingest-worker/src/factory.ts`
- Test: `apps/ingest-worker/test/factory.test.ts`

**Interfaces:**
- Consumes: everything above.
- Produces:
  - `class DiscordClient implements VoiceReceiverPort, AnnouncerPort`, constructed as `new DiscordClient({ token: string; guildId: string })`, with `connect(): Promise<void>` and `destroy(): Promise<void>`
  - `makeTranscriber(env?: NodeJS.ProcessEnv): Promise<AudioTranscriber>` and `makeSource(opts: { env?: NodeJS.ProcessEnv; incidentId: string; channelId: string | null; discord?: DiscordClient }): AudioSource` from `factory.ts`
  - Env contract: `ASR_PROVIDER=deepgram|stub` (default `stub`), `AUDIO_SOURCE=discord|wav` (default `wav`)

- [x] **Step 1: Write the failing test**

`apps/ingest-worker/test/factory.test.ts`:
```ts
import { describe, it, expect } from 'vitest';
import { makeTranscriber, makeSource } from '../src/factory.js';
import { DeepgramTranscriber } from '../src/transcribers/deepgram.js';
import { StubTranscriber } from '../src/transcribers/stub.js';
import { WavReplaySource } from '../src/sources/wav-replay.js';

describe('makeTranscriber', () => {
  it('defaults to the stub transcriber', async () => {
    const t = await makeTranscriber({ REPLAY_SCRIPT: 'fixtures/incident-checkout.script.json' });
    expect(t).toBeInstanceOf(StubTranscriber);
  });

  it('builds a Deepgram transcriber when asked', async () => {
    const t = await makeTranscriber({ ASR_PROVIDER: 'deepgram', DEEPGRAM_API_KEY: 'k' });
    expect(t).toBeInstanceOf(DeepgramTranscriber);
  });

  it('refuses to build Deepgram without an api key', async () => {
    await expect(makeTranscriber({ ASR_PROVIDER: 'deepgram' })).rejects.toThrow(
      /DEEPGRAM_API_KEY/,
    );
  });

  it('rejects an unknown provider instead of silently falling back', async () => {
    await expect(makeTranscriber({ ASR_PROVIDER: 'whisper-x' })).rejects.toThrow(/whisper-x/);
  });
});

describe('makeSource', () => {
  it('defaults to the wav replay source', () => {
    const s = makeSource({
      env: { REPLAY_WAV: 'fixtures/incident-checkout.wav' },
      incidentId: 'i1',
      channelId: null,
    });
    expect(s).toBeInstanceOf(WavReplaySource);
  });

  it('requires a channelId for the discord source', () => {
    expect(() =>
      makeSource({ env: { AUDIO_SOURCE: 'discord' }, incidentId: 'i1', channelId: null }),
    ).toThrow(/channelId/);
  });

  it('requires a discord client for the discord source', () => {
    expect(() =>
      makeSource({ env: { AUDIO_SOURCE: 'discord' }, incidentId: 'i1', channelId: 'c1' }),
    ).toThrow(/discord client/i);
  });
});
```

- [x] **Step 2: Run the test to verify it fails**

Run: `pnpm vitest run apps/ingest-worker/test/factory.test.ts`
Expected: FAIL — `Cannot find module '../src/factory.js'`

- [x] **Step 3: Add Discord dependencies**

```bash
cd apps/ingest-worker
pnpm add discord.js @discordjs/voice @discordjs/opus prism-media
cd ../..
pnpm install
```

- [x] **Step 4: Write the real Discord client**

`apps/ingest-worker/src/discord/client.ts`:
```ts
import { Client, GatewayIntentBits, ChannelType } from 'discord.js';
import {
  joinVoiceChannel,
  EndBehaviorType,
  type VoiceConnection,
} from '@discordjs/voice';
import prism from 'prism-media';
import { AsyncQueue } from '@clausetrace/shared';
import type { AnnouncerPort, SpeakerAudio, VoiceReceiverPort } from './ports.js';

export interface DiscordClientOptions {
  token: string;
  guildId: string;
}

/**
 * Real adapter for both ports. Discord delivers one Opus stream per speaking user;
 * each is decoded to 48 kHz 16-bit stereo PCM and surfaced as a SpeakerAudio.
 */
export class DiscordClient implements VoiceReceiverPort, AnnouncerPort {
  private readonly client: Client;
  private connection: VoiceConnection | null = null;
  private readonly out = new AsyncQueue<SpeakerAudio>();
  private readonly open = new Set<string>();

  constructor(private readonly opts: DiscordClientOptions) {
    this.client = new Client({
      intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildVoiceStates],
    });
  }

  async connect(): Promise<void> {
    await this.client.login(this.opts.token);
    await new Promise<void>((resolve) => {
      if (this.client.isReady()) resolve();
      else this.client.once('ready', () => resolve());
    });
  }

  async announce(channelId: string, text: string): Promise<string> {
    const channel = await this.client.channels.fetch(channelId);
    if (channel === null || !channel.isTextBased() || !('send' in channel)) {
      throw new Error(`channel ${channelId} is not text-capable`);
    }
    const message = await channel.send(text);
    return message.id;
  }

  async join(channelId: string): Promise<void> {
    const channel = await this.client.channels.fetch(channelId);
    if (channel === null || channel.type !== ChannelType.GuildVoice) {
      throw new Error(`channel ${channelId} is not a guild voice channel`);
    }

    this.connection = joinVoiceChannel({
      channelId,
      guildId: this.opts.guildId,
      adapterCreator: channel.guild.voiceAdapterCreator,
      selfDeaf: false, // must hear to transcribe
    });

    this.connection.receiver.speaking.on('start', (userId) => {
      if (this.open.has(userId)) return;
      this.open.add(userId);

      const opus = this.connection!.receiver.subscribe(userId, {
        end: { behavior: EndBehaviorType.AfterSilence, duration: 1000 },
      });
      const decoder = new prism.opus.Decoder({ rate: 48_000, channels: 2, frameSize: 960 });
      const pcm = new AsyncQueue<Buffer>();

      opus.pipe(decoder);
      decoder.on('data', (buf: Buffer) => pcm.push(buf));
      decoder.on('end', () => {
        pcm.close();
        this.open.delete(userId);
      });
      decoder.on('error', (err) => pcm.fail(err));

      const member = this.connection!.joinConfig.guildId
        ? this.client.guilds.cache.get(this.opts.guildId)?.members.cache.get(userId)
        : undefined;

      this.out.push({
        userId,
        displayName: member?.displayName ?? userId,
        pcm,
      });
    });
  }

  speakers(): AsyncIterable<SpeakerAudio> {
    return this.out;
  }

  async leave(): Promise<void> {
    this.connection?.destroy();
    this.connection = null;
    this.out.close();
  }

  async destroy(): Promise<void> {
    await this.leave();
    await this.client.destroy();
  }
}
```

- [x] **Step 5: Write the factory**

`apps/ingest-worker/src/factory.ts`:
```ts
import type { AudioSource, AudioTranscriber } from '@clausetrace/shared';
import { DeepgramTranscriber } from './transcribers/deepgram.js';
import { StubTranscriber, loadScript } from './transcribers/stub.js';
import { loadKeyterms } from './transcribers/keyterms.js';
import { WavReplaySource } from './sources/wav-replay.js';
import { DiscordVoiceSource } from './sources/discord-voice.js';
import type { DiscordClient } from './discord/client.js';

export async function makeTranscriber(
  env: NodeJS.ProcessEnv = process.env,
): Promise<AudioTranscriber> {
  const provider = env.ASR_PROVIDER ?? 'stub';

  if (provider === 'stub') {
    const scriptPath = env.REPLAY_SCRIPT;
    if (scriptPath === undefined) throw new Error('REPLAY_SCRIPT is required for ASR_PROVIDER=stub');
    return new StubTranscriber(await loadScript(scriptPath));
  }

  if (provider === 'deepgram') {
    const apiKey = env.DEEPGRAM_API_KEY;
    if (apiKey === undefined || apiKey === '') {
      throw new Error('DEEPGRAM_API_KEY is required for ASR_PROVIDER=deepgram');
    }
    return new DeepgramTranscriber({ apiKey, keyterms: await loadKeyterms() });
  }

  throw new Error(`unknown ASR_PROVIDER: ${provider}`);
}

export interface MakeSourceOptions {
  env?: NodeJS.ProcessEnv;
  incidentId: string;
  channelId: string | null;
  discord?: DiscordClient;
}

export function makeSource(opts: MakeSourceOptions): AudioSource {
  const env = opts.env ?? process.env;
  const kind = env.AUDIO_SOURCE ?? 'wav';

  if (kind === 'wav') {
    const filePath = env.REPLAY_WAV;
    if (filePath === undefined) throw new Error('REPLAY_WAV is required for AUDIO_SOURCE=wav');
    return new WavReplaySource({ filePath, speaker: null, realtime: true });
  }

  if (kind === 'discord') {
    if (opts.channelId === null) {
      throw new Error('channelId is required for AUDIO_SOURCE=discord');
    }
    if (opts.discord === undefined) {
      throw new Error('a discord client is required for AUDIO_SOURCE=discord');
    }
    return new DiscordVoiceSource({ receiver: opts.discord, channelId: opts.channelId });
  }

  throw new Error(`unknown AUDIO_SOURCE: ${kind}`);
}
```

- [x] **Step 6: Run the tests to verify they pass**

Run: `pnpm vitest run apps/ingest-worker/test/factory.test.ts`
Expected: PASS — 7 tests

- [x] **Step 7: Commit**

```bash
git add apps/ingest-worker
git commit -m "feat: real discord adapters and env-driven provider factory"
```

---

### Task 11: Worker control loop and lifecycle wiring

**Files:**
- Create: `apps/ingest-worker/src/control.ts`
- Modify: `apps/ingest-worker/src/index.ts`
- Modify: `apps/api/src/index.ts`
- Test: `apps/ingest-worker/test/control-loop.test.ts`

**Interfaces:**
- Consumes: `consumeControl`, `ensureControlGroup`, `ackControl`, `publishControl` from `@clausetrace/bus`; `makeSource`, `makeTranscriber` from `factory.js`; `runIngest` from `pipeline.js`; `CONSENT_TEXT` from `sources/discord-voice.js`.
- Produces: `startControlLoop(deps: ControlLoopDeps): { stop(): void; done: Promise<void> }` where
  `ControlLoopDeps = { redis: RedisClient; group: string; consumer: string; announcer?: AnnouncerPort; onConsent?: (incidentId: string, messageId: string) => Promise<void>; startCapture: (incidentId: string, channelId: string | null) => Promise<void>; stopCapture: (incidentId: string) => Promise<void>; onError?: (err: unknown) => void }`

- [x] **Step 1: Write the failing test**

`apps/ingest-worker/test/control-loop.test.ts`:
```ts
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import {
  createRedis,
  CONTROL_STREAM,
  publishControl,
  ensureControlGroup,
  type RedisClient,
} from '@clausetrace/bus';
import { startControlLoop } from '../src/control.js';
import { FakeAnnouncer } from './fakes/discord.js';
import { CONSENT_TEXT } from '../src/sources/discord-voice.js';

let redis: RedisClient;
const incidentId = '3f8a1c2e-0000-4000-8000-000000000040';

beforeAll(async () => {
  redis = createRedis();
  await redis.del(CONTROL_STREAM);
});
afterAll(async () => {
  await redis.quit();
});

async function waitFor(fn: () => boolean, ms = 5000): Promise<void> {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (fn()) return;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error('timed out');
}

describe('startControlLoop', () => {
  it('announces consent before starting capture, and stops on leave', async () => {
    await ensureControlGroup(redis, 'loop-1');
    const order: string[] = [];
    const consented: string[] = [];

    // Records into the SAME array as startCapture, so the ordering assertion
    // below actually proves consent-before-capture rather than assuming it.
    const announcer = {
      announced: [] as Array<{ channelId: string; text: string }>,
      async announce(channelId: string, text: string): Promise<string> {
        this.announced.push({ channelId, text });
        order.push('announce');
        return 'msg-1';
      },
    };

    const loop = startControlLoop({
      redis: createRedis(),
      group: 'loop-1',
      consumer: 'c1',
      announcer,
      onConsent: async (_id, messageId) => {
        consented.push(messageId);
      },
      startCapture: async () => {
        order.push('capture');
      },
      stopCapture: async () => {
        order.push('stop');
      },
    });

    await publishControl(redis, { type: 'join', incidentId, channelId: 'chan-1' });
    await waitFor(() => order.includes('capture'));

    expect(announcer.announced).toEqual([{ channelId: 'chan-1', text: CONSENT_TEXT }]);
    // Consent must be posted BEFORE any audio is captured — a legal requirement.
    expect(order).toEqual(['announce', 'capture']);
    expect(consented).toEqual(['msg-1']);

    await publishControl(redis, { type: 'leave', incidentId, channelId: null });
    await waitFor(() => order.includes('stop'));

    loop.stop();
    await loop.done;
  }, 20000);

  it('skips the announcement when the join carries no channel', async () => {
    await ensureControlGroup(redis, 'loop-2');
    const announcer = new FakeAnnouncer();
    let started = false;

    const loop = startControlLoop({
      redis: createRedis(),
      group: 'loop-2',
      consumer: 'c1',
      announcer,
      startCapture: async () => {
        started = true;
      },
      stopCapture: async () => undefined,
    });

    await publishControl(redis, {
      type: 'join',
      incidentId: '3f8a1c2e-0000-4000-8000-000000000041',
      channelId: null,
    });
    await waitFor(() => started);

    expect(announcer.announced).toEqual([]);
    loop.stop();
    await loop.done;
  }, 20000);
});
```

- [x] **Step 2: Run the test to verify it fails**

Run: `pnpm vitest run apps/ingest-worker/test/control-loop.test.ts`
Expected: FAIL — `Cannot find module '../src/control.js'`

- [x] **Step 3: Write the control loop**

`apps/ingest-worker/src/control.ts`:
```ts
import {
  ackControl,
  consumeControl,
  ensureControlGroup,
  type RedisClient,
} from '@clausetrace/bus';
import type { AnnouncerPort } from './discord/ports.js';
import { CONSENT_TEXT } from './sources/discord-voice.js';

export interface ControlLoopDeps {
  redis: RedisClient;
  group: string;
  consumer: string;
  announcer?: AnnouncerPort;
  /** Persist the consent message id against the incident. */
  onConsent?: (incidentId: string, messageId: string) => Promise<void>;
  startCapture: (incidentId: string, channelId: string | null) => Promise<void>;
  stopCapture: (incidentId: string) => Promise<void>;
  onError?: (err: unknown) => void;
}

export interface ControlLoopHandle {
  stop(): void;
  done: Promise<void>;
}

export function startControlLoop(deps: ControlLoopDeps): ControlLoopHandle {
  let running = true;

  const done = (async () => {
    await ensureControlGroup(deps.redis, deps.group);

    for await (const entry of consumeControl(
      deps.redis,
      deps.group,
      deps.consumer,
      200,
      () => running,
    )) {
      const { type, incidentId, channelId } = entry.command;

      if (type === 'join') {
        // Consent is posted BEFORE capture begins — a legal requirement, not a nicety.
        if (deps.announcer && channelId !== null) {
          const messageId = await deps.announcer.announce(channelId, CONSENT_TEXT);
          await deps.onConsent?.(incidentId, messageId);
        }
        await deps.startCapture(incidentId, channelId);
      } else {
        await deps.stopCapture(incidentId);
      }

      await ackControl(deps.redis, deps.group, entry.seq);
    }

    await deps.redis.quit();
  })().catch((err: unknown) => {
    if (deps.onError) deps.onError(err);
    else console.error(JSON.stringify({ msg: 'control loop failed' }), err);
  });

  return {
    stop() {
      running = false;
    },
    done,
  };
}
```

- [x] **Step 4: Wire the worker entrypoint**

Replace `apps/ingest-worker/src/index.ts`:
```ts
import { createRedis, publishControl } from '@clausetrace/bus';
import { startControlLoop } from './control.js';
import { makeSource, makeTranscriber } from './factory.js';
import { runIngest } from './pipeline.js';
import { DiscordClient } from './discord/client.js';

const env = process.env;
const useDiscord = (env.AUDIO_SOURCE ?? 'wav') === 'discord';

const discord =
  useDiscord && env.DISCORD_BOT_TOKEN && env.DISCORD_GUILD_ID
    ? new DiscordClient({ token: env.DISCORD_BOT_TOKEN, guildId: env.DISCORD_GUILD_ID })
    : undefined;

if (discord) await discord.connect();

const active = new Map<string, AbortController>();

async function startCapture(incidentId: string, channelId: string | null): Promise<void> {
  if (active.has(incidentId)) return;
  const controller = new AbortController();
  active.set(incidentId, controller);

  const source = makeSource({ env, incidentId, channelId, discord });
  const transcriber = await makeTranscriber(env);
  const redis = createRedis();

  void runIngest({ source, transcriber, redis, incidentId })
    .then((published) =>
      console.log(JSON.stringify({ msg: 'capture finished', incidentId, published })),
    )
    .catch((err: unknown) =>
      console.error(JSON.stringify({ msg: 'capture failed', incidentId }), err),
    )
    .finally(() => {
      active.delete(incidentId);
      void redis.quit();
    });
}

async function stopCapture(incidentId: string): Promise<void> {
  active.get(incidentId)?.abort();
  active.delete(incidentId);
  if (discord) await discord.leave();
}

const loop = startControlLoop({
  redis: createRedis(),
  group: 'ingest',
  consumer: `worker-${process.pid}`,
  announcer: discord,
  startCapture,
  stopCapture,
});

console.log(JSON.stringify({ msg: 'ingest worker ready', source: env.AUDIO_SOURCE ?? 'wav' }));

// One-shot mode retained for the Phase 1 e2e: replay immediately when told to.
if (env.INCIDENT_ID && !useDiscord) {
  const redis = createRedis();
  await publishControl(redis, { type: 'join', incidentId: env.INCIDENT_ID, channelId: null });
  await redis.quit();
}

process.on('SIGTERM', () => {
  loop.stop();
  void discord?.destroy();
});
```

- [x] **Step 5: Wire the API to publish control commands**

In `apps/api/src/index.ts`, add the import:
```ts
import { publishControl } from '@clausetrace/bus';
```

and pass the two new callbacks into `createServer`:
```ts
const controlRedis = createRedis();

const httpServer = createHttpServer(
  createServer({
    pool,
    onConsume: consume,
    onIncidentOpened: (incidentId, channelId) => {
      consume(incidentId);
      void publishControl(controlRedis, { type: 'join', incidentId, channelId }).catch(
        (err: unknown) => console.error(JSON.stringify({ msg: 'join publish failed' }), err),
      );
    },
    onIncidentClosed: (incidentId, channelId) => {
      void publishControl(controlRedis, { type: 'leave', incidentId, channelId }).catch(
        (err: unknown) => console.error(JSON.stringify({ msg: 'leave publish failed' }), err),
      );
    },
  }),
);
```

- [x] **Step 6: Run the full suite**

Run: `pnpm -r build && pnpm test`
Expected: PASS — all suites

- [x] **Step 7: Verify the Phase 1 e2e still passes**

Run: `pnpm fixtures && pnpm --filter @clausetrace/e2e test`
Expected: PASS — 2 tests. The walking skeleton must survive the ingestion rewrite.

- [x] **Step 8: Commit**

```bash
git add apps/ingest-worker apps/api
git commit -m "feat: worker control loop and incident lifecycle wiring"
```

---

### Task 12: Credential-gated live check

Everything above is verified without credentials. This is the one manual step that proves the real services work, run by whoever holds the keys.

**Files:**
- Create: `scripts/live-check.mjs`
- Create: `.env.example`
- Modify: `README.md`

**Interfaces:**
- Consumes: `DeepgramTranscriber`, `WavReplaySource`, `makeTranscriber`.
- Produces: `node scripts/live-check.mjs` — exits 0 on success, non-zero with a diagnostic on failure.

- [x] **Step 1: Write the env template**

`.env.example`:
```
# Copy to .env (gitignored) and fill in. Never commit real values.
DEEPGRAM_API_KEY=
DISCORD_BOT_TOKEN=
DISCORD_GUILD_ID=
ASR_PROVIDER=deepgram
AUDIO_SOURCE=discord
DATABASE_URL=postgres://postgres:postgres@localhost:5433/clausetrace_test
REDIS_URL=redis://localhost:6380
```

- [x] **Step 2: Write the live check**

`scripts/live-check.mjs`:
```js
// Credential-gated verification against the REAL Deepgram API.
// Requires DEEPGRAM_API_KEY. Not part of CI — nothing here runs without a key.
//   node scripts/live-check.mjs
import { WavReplaySource } from '../apps/ingest-worker/dist/sources/wav-replay.js';
import { DeepgramTranscriber } from '../apps/ingest-worker/dist/transcribers/deepgram.js';
import { loadKeyterms } from '../apps/ingest-worker/dist/transcribers/keyterms.js';

const key = process.env.DEEPGRAM_API_KEY;
if (!key) {
  console.error('DEEPGRAM_API_KEY is not set — nothing to check.');
  process.exit(2);
}

const wav = process.argv[2] ?? 'fixtures/incident-checkout.wav';
console.log(`streaming ${wav} to Deepgram…`);

const source = new WavReplaySource({ filePath: wav, speaker: 'LiveCheck', realtime: true });
const transcriber = new DeepgramTranscriber({ apiKey: key, keyterms: await loadKeyterms() });

let segments = 0;
let finals = 0;
const started = Date.now();

for await (const seg of transcriber.stream(source.subscribe('live-check'))) {
  segments++;
  if (seg.isFinal) finals++;
  console.log(`${seg.isFinal ? 'FINAL ' : 'interim'} [${seg.externalId}] ${seg.text}`);
}

const elapsed = ((Date.now() - started) / 1000).toFixed(1);
console.log(`\n${segments} segments (${finals} final) in ${elapsed}s`);

if (segments === 0) {
  console.error('No segments returned. The default fixture is SILENCE — supply real speech:');
  console.error('  node scripts/live-check.mjs path/to/real-speech.wav');
  process.exit(1);
}
process.exit(0);
```

- [x] **Step 3: Document it**

Append to `README.md`:
```markdown
## Live verification (needs credentials)

Everything in CI runs against fakes. To verify the real services:

```bash
cp .env.example .env    # fill in DEEPGRAM_API_KEY
pnpm -r build
node scripts/live-check.mjs path/to/real-speech.wav
```

The committed fixture is **silence**, so it will return zero segments — supply a
WAV of real speech (16 kHz, 16-bit, mono).

For Discord, additionally set `DISCORD_BOT_TOKEN` and `DISCORD_GUILD_ID`, invite
the bot with the **Connect** and **Speak** voice permissions plus **Send Messages**,
then run the worker with `AUDIO_SOURCE=discord ASR_PROVIDER=deepgram`.
```

- [x] **Step 4: Verify the script fails cleanly without a key**

Run: `DEEPGRAM_API_KEY= node scripts/live-check.mjs`
Expected: exit code 2, message `DEEPGRAM_API_KEY is not set — nothing to check.`

- [x] **Step 5: Commit**

```bash
git add scripts/live-check.mjs .env.example README.md
git commit -m "feat: credential-gated live check against real Deepgram"
```

---

## Phase 2 Definition of Done

- [x] `pnpm test` green — Phase 1's 42 tests plus roughly 60 new
- [x] `pnpm --filter @clausetrace/e2e test` still green (the skeleton survives the rewrite)
- [x] `pnpm typecheck` and `pnpm -r build` clean
- [x] CI green on both jobs
- [x] No test requires a network credential
- [x] `POST /api/incidents` with a `channelId` publishes a `join`; `POST /api/incidents/:id/close` publishes a `leave` and returns `mttrSeconds`
- [x] The consent notice is posted before capture and its message id persisted — the persistence half was wired after the merge: `POST /api/incidents/:id/consent` plus `reportConsent` in the worker
- [ ] **Deferred to the credential holder:** `node scripts/live-check.mjs` against real Deepgram, and a real Discord voice-channel capture

---

## Subsequent Plans

| Plan | Spec weeks | Scope |
|---|---|---|
| **Phase 3 — Memory** | 2–4 (parallel) | Corpus mining, `knowledge_docs`/`knowledge_chunks`/`doc_entities`, local ONNX embedder, three-signal hybrid retrieval with RRF + IDF, `POST /api/search` |
| **Phase 4 — NLP pipeline** | 4–6 | `redactor`, `asrRepair`, `normalizer`, `regexExtractor`, Groq `entityExtractor`, situation-query wiring, `entity_mentions` |
| **Phase 5 — Closure and hardening** | 6–8 | Post-mortem generator, template fallback, corpus write-back, Supabase Auth, RLS enforcement, degradation ladder, `pipeline:health`, Ollama and faster-whisper adapters |
| **Phase 6 — Evaluation** | 8–10 | Benchmark freeze, eval harness, retrieval ablation, ASR technical-term analysis, latency instrumentation |
| **Phase 7 — Study and polish** | 10–12 | MTTR study, Layout B completion, "Seen before" and entity panels, post-mortem viewer, history, export |
