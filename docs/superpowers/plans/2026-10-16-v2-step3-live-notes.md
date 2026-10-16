# v2 Step 3 — Live Notes and Meeting Type Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** While a meeting runs, the copilot keeps rolling notes in the playbook's sections. Every bullet cites the transcript lines behind it. About a minute in, the copilot names the meeting's type, and anyone can change that. Closing a meeting stores its decisions and action items.

**Architecture:**
- A new `@clausetrace/llm` package puts every model call behind one router, with a timeout, a single wait on a short rate limit, and provider fallback (Groq → any OpenAI-compatible fallback → Ollama).
- In the api, two per-meeting units listen to final transcript segments:
  - the **notes engine**: every 8 segments or 30 s, it combines the current notes with the new lines to produce updated notes, which are stored and broadcast;
  - the **classifier**: it runs once there is 60 s and 40 words of talk, re-checks at 180 s if unsure, and never overrides a person.
- The dashboard gets a notes panel and a type chip.

**Tech Stack:** TypeScript, zod 3.23.8, Express, Socket.io, Postgres, React + Zustand + Tailwind, vitest + supertest + Testing Library.

**Spec:** `docs/superpowers/specs/2026-10-15-team-memory-copilot-design.md` §3 Tier 1, §4.1 (LLM router, type classifier, notes engine), §5 (`meeting_notes`, `decisions`, `action_items`), §6 steps 3–4 and 8, §8 LLM.

## Global Constraints

- Router: 8 s timeout per call. On a 429 whose `retry-after` is ≤ 2 s, wait once and retry the same provider. Every other failure moves on to the next provider. When all providers fail, throw `LlmUnavailableError`.
- Notes cadence: every 8 final segments, or 30 s after the last update when at least one new final segment exists. After a failure the interval doubles, up to 60 s, and it resets on success. Spec §8 asks for a per-meeting token budget; this adaptive interval is that mechanism.
- A bullet without a citation is dropped. A cited id that is not a transcript segment of this meeting is removed, and a bullet left with no ids is dropped.
- Classifier: the first run needs ≥ 60 s since the first final segment and ≥ 40 words. If confidence < 0.7, it re-checks once at ≥ 180 s. It never changes a type whose `type_source` is `user`.
- When no provider is configured (`chooseLlm` returns `null`), the meeting runs with transcript, entities and matches, as today, and no notes or classification.
- New socket events: `notes:update` (replace semantics, newest `version` wins) and `meeting:type`.
- Decisions and action items are written once, when the meeting closes, from its final notes. Per-update writes would duplicate bullets the model rephrases from one update to the next.
- `segment_ids` are the transcript's external ids, which are strings, so they are stored as `text[]`. The spec says `int[]`, but the external id is a string.
- **Deferred to step 4:** the post-mortem generator and the LLM entity extractor move onto the router there, when the summariser is generalised. The questions and agenda features are Tier 2.
- Run tests from the repo root, with `pnpm db:up` first and `pnpm -r build` before any test run that crosses packages.

## File map

| File | Status | Responsibility |
|---|---|---|
| `packages/llm/{package.json,tsconfig.json}` | create | package shell |
| `packages/llm/src/types.ts` | create | `Llm`, `LlmRequest`, `LlmProvider`, errors |
| `packages/llm/src/openai-compatible.ts` | create | one HTTP provider |
| `packages/llm/src/router.ts` | create | timeout, 429 wait, fallback |
| `packages/llm/src/json.ts` | create | `completeJson`: schema validation plus one repair round |
| `packages/llm/src/fake.ts` | create | `FakeLlm` for tests across packages |
| `packages/llm/src/index.ts` | create | exports |
| `packages/llm/test/*.test.ts` | create | provider, router, json, fake |
| `apps/api/src/llm.ts` + `test/llm.test.ts` | create | `chooseLlm(env)` |
| `db/migrations/011_notes.sql` | create | `meeting_notes`, `decisions`, `action_items` |
| `apps/api/src/db/notes.ts` + test | create | read/save notes, save outcomes |
| `apps/api/src/db/meetings.ts` | modify | `setMeetingType` |
| `packages/shared/src/events.ts` (+ test) | modify | notes and type events |
| `apps/web/src/store/meetingStore.ts` (+ test) | modify | reducer cases for the two events |
| `apps/api/src/pipeline/notes.ts` + test | create | notes engine |
| `apps/api/src/pipeline/classify.ts` + test | create | type classifier |
| `apps/api/src/server.ts` + `test/meetings-endpoint.test.ts` | modify | `PATCH /api/meetings/:id/type` |
| `apps/api/src/db/snapshot.ts`, `socket/gateway.ts` (+ tests) | modify | reconnecting clients get notes and type |
| `apps/api/src/index.ts` | modify | wiring |
| `apps/web/src/panels/NotesPanel.tsx` + test | create | live notes |
| `apps/web/src/components/TypeChip.tsx` + test | create | type, its source and confidence, change control |
| `apps/web/src/App.tsx`, `components/MeetingHeader.tsx`, `api.ts` | modify | layout, chip, PATCH call |
| `.env.example` | modify | LLM provider variables |

---

### Task 1: `@clausetrace/llm`

**Files:** everything under `packages/llm/`.

**Interfaces — Produces:**

```ts
export interface LlmMessage { role: 'system' | 'user' | 'assistant'; content: string }
export interface LlmRequest { tag: string; messages: LlmMessage[]; maxTokens?: number; json?: boolean }
export interface LlmResponse { text: string; provider: string }
export interface Llm { complete(req: LlmRequest): Promise<LlmResponse> }
export interface LlmProvider { readonly name: string; complete(req: LlmRequest, signal: AbortSignal): Promise<string> }
export class ProviderError extends Error { status: number | null; retryAfterMs: number | null }
export class LlmUnavailableError extends Error { failures: string[] }
export class LlmInvalidOutputError extends Error {}
export class OpenAiCompatibleProvider implements LlmProvider { constructor(o: { name: string; baseUrl: string; model: string; apiKey?: string; fetchImpl?: typeof fetch }) }
export function createRouter(o: { providers: LlmProvider[]; timeoutMs?: number; maxRetryWaitMs?: number; onFailure?: (provider: string, err: unknown) => void; sleep?: (ms: number) => Promise<void> }): Llm
export function completeJson<T>(llm: Llm, req: Omit<LlmRequest, 'json'>, schema: z.ZodType<T>): Promise<{ value: T; provider: string }>
export class FakeLlm implements Llm { calls: LlmRequest[]; reply(tag: string, ...answers: Array<string | object | Error>): this }
```

- [ ] **Step 1: Package shell.**

`packages/llm/package.json`:

```json
{
  "name": "@clausetrace/llm",
  "version": "0.1.0",
  "type": "module",
  "main": "./dist/index.js",
  "types": "./dist/index.d.ts",
  "exports": { ".": { "types": "./dist/index.d.ts", "default": "./dist/index.js" } },
  "dependencies": { "zod": "3.23.8" },
  "scripts": {
    "build": "tsc -p tsconfig.json",
    "typecheck": "tsc -p tsconfig.json --noEmit"
  }
}
```

`packages/llm/tsconfig.json`: the same as `packages/playbooks/tsconfig.json`. Then run `pnpm install`.

- [ ] **Step 2: Failing tests.** Create `packages/llm/test/llm.test.ts`:

```ts
import { describe, it, expect } from 'vitest';
import { z } from 'zod';
import {
  OpenAiCompatibleProvider,
  createRouter,
  completeJson,
  FakeLlm,
  ProviderError,
  LlmUnavailableError,
  LlmInvalidOutputError,
  type LlmProvider,
  type LlmRequest,
} from '../src/index.js';

const req: LlmRequest = { tag: 't', messages: [{ role: 'user', content: 'hi' }] };

function provider(name: string, behave: Array<string | Error>): LlmProvider & { calls: number } {
  return {
    name,
    calls: 0,
    async complete() {
      this.calls++;
      const next = behave.shift();
      if (next === undefined) throw new Error('no more');
      if (next instanceof Error) throw next;
      return next;
    },
  };
}

describe('OpenAiCompatibleProvider', () => {
  it('posts a chat completion and returns the message content', async () => {
    let body: Record<string, unknown> = {};
    let auth: string | undefined;
    const fetchImpl = (async (_url: string | URL, init?: RequestInit) => {
      body = JSON.parse(String(init?.body));
      auth = (init?.headers as Record<string, string>).authorization;
      return new Response(JSON.stringify({ choices: [{ message: { content: '{"ok":1}' } }] }));
    }) as typeof fetch;
    const p = new OpenAiCompatibleProvider({ name: 'groq', baseUrl: 'http://x/v1', model: 'm', apiKey: 'k', fetchImpl });

    const text = await p.complete({ ...req, json: true, maxTokens: 50 }, AbortSignal.timeout(1000));

    expect(text).toBe('{"ok":1}');
    expect(body).toMatchObject({ model: 'm', temperature: 0, max_tokens: 50, response_format: { type: 'json_object' } });
    expect(auth).toBe('Bearer k');
  });

  it('turns an error status into a ProviderError carrying retry-after', async () => {
    const fetchImpl = (async () =>
      new Response('slow down', { status: 429, headers: { 'retry-after': '1' } })) as typeof fetch;
    const p = new OpenAiCompatibleProvider({ name: 'groq', baseUrl: 'http://x/v1', model: 'm', fetchImpl });
    const err = await p.complete(req, AbortSignal.timeout(1000)).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ProviderError);
    expect((err as ProviderError).status).toBe(429);
    expect((err as ProviderError).retryAfterMs).toBe(1000);
  });
});

describe('createRouter', () => {
  it('answers from the first provider that works', async () => {
    const a = provider('a', [new ProviderError('a 500', 500, null)]);
    const b = provider('b', ['from b']);
    const res = await createRouter({ providers: [a, b] }).complete(req);
    expect(res).toEqual({ text: 'from b', provider: 'b' });
  });

  it('waits once on a short rate limit and retries the same provider', async () => {
    const waits: number[] = [];
    const a = provider('a', [new ProviderError('a 429', 429, 500), 'from a']);
    const res = await createRouter({
      providers: [a],
      sleep: async (ms) => void waits.push(ms),
    }).complete(req);
    expect(res.provider).toBe('a');
    expect(waits).toEqual([500]);
  });

  it('moves on instead of waiting out a long rate limit', async () => {
    const a = provider('a', [new ProviderError('a 429', 429, 30_000)]);
    const b = provider('b', ['from b']);
    const res = await createRouter({ providers: [a, b], sleep: async () => undefined }).complete(req);
    expect(res.provider).toBe('b');
    expect(a.calls).toBe(1);
  });

  it('reports every failure when nothing answers', async () => {
    const seen: string[] = [];
    const err = await createRouter({
      providers: [provider('a', [new Error('down')]), provider('b', [new Error('down too')])],
      onFailure: (name) => seen.push(name),
    })
      .complete(req)
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(LlmUnavailableError);
    expect((err as LlmUnavailableError).failures).toEqual(['a: down', 'b: down too']);
    expect(seen).toEqual(['a', 'b']);
  });

  it('gives up on a provider that hangs past the timeout', async () => {
    const hang: LlmProvider = {
      name: 'hang',
      complete: (_r, signal) =>
        new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason))),
    };
    const res = await createRouter({ providers: [hang, provider('b', ['ok'])], timeoutMs: 20 }).complete(req);
    expect(res.provider).toBe('b');
  });
});

describe('completeJson', () => {
  const Schema = z.object({ n: z.number() });

  it('parses a valid answer', async () => {
    const llm = new FakeLlm().reply('t', { n: 1 });
    expect((await completeJson(llm, req, Schema)).value).toEqual({ n: 1 });
    expect(llm.calls[0]!.json).toBe(true);
  });

  it('asks once for a repair, showing the model its own answer and the error', async () => {
    const llm = new FakeLlm().reply('t', { n: 'one' }, { n: 1 });
    expect((await completeJson(llm, req, Schema)).value).toEqual({ n: 1 });
    const repair = llm.calls[1]!.messages;
    expect(repair.at(-2)).toEqual({ role: 'assistant', content: '{"n":"one"}' });
    expect(repair.at(-1)!.content).toMatch(/invalid/);
  });

  it('fails after the repair is invalid too', async () => {
    const llm = new FakeLlm().reply('t', 'not json', 'still not');
    await expect(completeJson(llm, req, Schema)).rejects.toBeInstanceOf(LlmInvalidOutputError);
  });
});

describe('FakeLlm', () => {
  it('is unavailable for a tag with nothing scripted', async () => {
    await expect(new FakeLlm().complete(req)).rejects.toBeInstanceOf(LlmUnavailableError);
  });
});
```

Run: `pnpm exec vitest run packages/llm` → FAIL (module missing).

- [ ] **Step 3: Implement.**

`packages/llm/src/types.ts`:

```ts
export interface LlmMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface LlmRequest {
  /** Names the caller in logs, and keys scripted replies in FakeLlm. */
  tag: string;
  messages: LlmMessage[];
  maxTokens?: number;
  json?: boolean;
}

export interface LlmResponse {
  text: string;
  provider: string;
}

export interface Llm {
  complete(req: LlmRequest): Promise<LlmResponse>;
}

export interface LlmProvider {
  readonly name: string;
  complete(req: LlmRequest, signal: AbortSignal): Promise<string>;
}

export class ProviderError extends Error {
  constructor(
    message: string,
    readonly status: number | null,
    readonly retryAfterMs: number | null,
  ) {
    super(message);
    this.name = 'ProviderError';
  }
}

/** Every configured provider failed. Callers degrade; they never crash the meeting. */
export class LlmUnavailableError extends Error {
  constructor(readonly failures: string[]) {
    super(`no language model answered: ${failures.join('; ')}`);
    this.name = 'LlmUnavailableError';
  }
}

export class LlmInvalidOutputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'LlmInvalidOutputError';
  }
}
```

`packages/llm/src/openai-compatible.ts`:

```ts
import { z } from 'zod';
import { ProviderError, type LlmProvider, type LlmRequest } from './types.js';

const ChatCompletionSchema = z.object({
  choices: z.array(z.object({ message: z.object({ content: z.string() }) })).min(1),
});

export interface OpenAiCompatibleOptions {
  name: string;
  baseUrl: string;
  model: string;
  /** Omitted for a local server: Ollama has no auth. */
  apiKey?: string;
  fetchImpl?: typeof fetch;
}

/** Groq, OpenRouter, Gemini's compatibility endpoint and Ollama all speak this API. */
export class OpenAiCompatibleProvider implements LlmProvider {
  readonly name: string;
  private readonly fetchImpl: typeof fetch;

  constructor(private readonly opts: OpenAiCompatibleOptions) {
    this.name = opts.name;
    this.fetchImpl = opts.fetchImpl ?? fetch;
  }

  async complete(req: LlmRequest, signal: AbortSignal): Promise<string> {
    const res = await this.fetchImpl(`${this.opts.baseUrl}/chat/completions`, {
      method: 'POST',
      signal,
      headers: {
        'content-type': 'application/json',
        ...(this.opts.apiKey ? { authorization: `Bearer ${this.opts.apiKey}` } : {}),
      },
      body: JSON.stringify({
        model: this.opts.model,
        messages: req.messages,
        temperature: 0,
        max_tokens: req.maxTokens ?? 1024,
        ...(req.json ? { response_format: { type: 'json_object' } } : {}),
      }),
    });
    if (!res.ok) {
      throw new ProviderError(`${this.name} ${res.status}`, res.status, retryAfterMs(res.headers.get('retry-after')));
    }
    return ChatCompletionSchema.parse(await res.json()).choices[0]!.message.content;
  }
}

function retryAfterMs(header: string | null): number | null {
  if (header === null) return null;
  const seconds = Number(header);
  return Number.isFinite(seconds) ? seconds * 1000 : null;
}
```

`packages/llm/src/router.ts`:

```ts
import { LlmUnavailableError, ProviderError, type Llm, type LlmProvider } from './types.js';

export interface RouterOptions {
  providers: LlmProvider[];
  timeoutMs?: number;
  /** A rate limit that clears within this is worth waiting for; a longer one is not. */
  maxRetryWaitMs?: number;
  onFailure?: (provider: string, err: unknown) => void;
  sleep?: (ms: number) => Promise<void>;
}

const message = (err: unknown): string => (err instanceof Error ? err.message : String(err));

export function createRouter(opts: RouterOptions): Llm {
  const timeoutMs = opts.timeoutMs ?? 8_000;
  const maxRetryWaitMs = opts.maxRetryWaitMs ?? 2_000;
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));

  return {
    async complete(req) {
      const failures: string[] = [];
      for (const provider of opts.providers) {
        for (let attempt = 0; attempt < 2; attempt++) {
          try {
            return { text: await provider.complete(req, AbortSignal.timeout(timeoutMs)), provider: provider.name };
          } catch (err: unknown) {
            opts.onFailure?.(provider.name, err);
            failures.push(`${provider.name}: ${message(err)}`);
            const wait = err instanceof ProviderError && err.status === 429 ? err.retryAfterMs : null;
            if (attempt === 0 && wait !== null && wait <= maxRetryWaitMs) {
              await sleep(wait);
              continue;
            }
            break;
          }
        }
      }
      throw new LlmUnavailableError(failures);
    },
  };
}
```

`packages/llm/src/json.ts`:

```ts
import type { z } from 'zod';
import { LlmInvalidOutputError, type Llm, type LlmRequest } from './types.js';

type Parsed<T> = { ok: true; value: T } | { ok: false; error: string };

function parse<T>(text: string, schema: z.ZodType<T>): Parsed<T> {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return { ok: false, error: 'the reply was not JSON' };
  }
  const result = schema.safeParse(json);
  return result.success
    ? { ok: true, value: result.data }
    : { ok: false, error: result.error.issues.map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`).join('; ') };
}

/** One repair round: models fix a shown mistake far more reliably than they avoid it. */
export async function completeJson<T>(
  llm: Llm,
  req: Omit<LlmRequest, 'json'>,
  schema: z.ZodType<T>,
): Promise<{ value: T; provider: string }> {
  const first = await llm.complete({ ...req, json: true });
  const parsed = parse(first.text, schema);
  if (parsed.ok) return { value: parsed.value, provider: first.provider };

  const second = await llm.complete({
    ...req,
    json: true,
    messages: [
      ...req.messages,
      { role: 'assistant', content: first.text },
      { role: 'user', content: `That reply was invalid: ${parsed.error}. Reply again with corrected JSON only.` },
    ],
  });
  const reparsed = parse(second.text, schema);
  if (reparsed.ok) return { value: reparsed.value, provider: second.provider };
  throw new LlmInvalidOutputError(reparsed.error);
}
```

`packages/llm/src/fake.ts`:

```ts
import { LlmUnavailableError, type Llm, type LlmRequest, type LlmResponse } from './types.js';

/** Scripted replies keyed by request tag, so tests never touch a network. */
export class FakeLlm implements Llm {
  readonly calls: LlmRequest[] = [];
  private readonly scripts = new Map<string, Array<string | Error>>();

  reply(tag: string, ...answers: Array<string | object | Error>): this {
    const queue = this.scripts.get(tag) ?? [];
    for (const a of answers) queue.push(typeof a === 'string' || a instanceof Error ? a : JSON.stringify(a));
    this.scripts.set(tag, queue);
    return this;
  }

  async complete(req: LlmRequest): Promise<LlmResponse> {
    this.calls.push(req);
    const next = this.scripts.get(req.tag)?.shift();
    if (next === undefined) throw new LlmUnavailableError([`fake: nothing scripted for ${req.tag}`]);
    if (next instanceof Error) throw next;
    return { text: next, provider: 'fake' };
  }
}
```

`packages/llm/src/index.ts`:

```ts
export * from './types.js';
export { OpenAiCompatibleProvider, type OpenAiCompatibleOptions } from './openai-compatible.js';
export { createRouter, type RouterOptions } from './router.js';
export { completeJson } from './json.js';
export { FakeLlm } from './fake.js';
```

- [ ] **Step 4: Verify.** `pnpm exec vitest run packages/llm` → 11 passed. `pnpm --filter @clausetrace/llm build` → clean.

- [ ] **Step 5: Commit** `feat(llm): one router for every model call — timeout, short rate-limit wait, fallback`.

---

### Task 2: `chooseLlm`

**Files:** create `apps/api/src/llm.ts`, `apps/api/test/llm.test.ts`; modify `apps/api/package.json` (add `"@clausetrace/llm": "workspace:*"` as one line) and `.env.example`.

**Interfaces — Produces:** `chooseLlm(env: NodeJS.ProcessEnv, onFailure?: (provider: string, err: unknown) => void): Llm | null` and `llmProviderNames(env): string[]`.

- [ ] **Step 1: Failing test** `apps/api/test/llm.test.ts`:

```ts
import { describe, it, expect } from 'vitest';
import { chooseLlm, llmProviderNames } from '../src/llm.js';

describe('chooseLlm', () => {
  it('is null when nothing is configured: the meeting runs without notes', () => {
    expect(chooseLlm({})).toBeNull();
  });

  it('orders Groq, then the fallback, then Ollama', () => {
    expect(
      llmProviderNames({
        GROQ_API_KEY: 'g',
        LLM_FALLBACK_BASE_URL: 'https://openrouter.ai/api/v1',
        LLM_FALLBACK_MODEL: 'meta-llama/llama-3.3-70b-instruct:free',
        LLM_FALLBACK_NAME: 'openrouter',
        OLLAMA_BASE_URL: 'http://127.0.0.1:11434/v1',
      }),
    ).toEqual(['groq', 'openrouter', 'ollama']);
  });

  it('skips a fallback with no model', () => {
    expect(llmProviderNames({ GROQ_API_KEY: 'g', LLM_FALLBACK_BASE_URL: 'https://x' })).toEqual(['groq']);
  });
});
```

Run it → FAIL.

- [ ] **Step 2: Implement** `apps/api/src/llm.ts`:

```ts
import { OpenAiCompatibleProvider, createRouter, type Llm, type LlmProvider } from '@clausetrace/llm';

function providers(env: NodeJS.ProcessEnv): LlmProvider[] {
  const list: LlmProvider[] = [];
  if (env.GROQ_API_KEY) {
    list.push(
      new OpenAiCompatibleProvider({
        name: 'groq',
        baseUrl: env.GROQ_BASE_URL ?? 'https://api.groq.com/openai/v1',
        model: env.GROQ_MODEL ?? 'openai/gpt-oss-120b',
        apiKey: env.GROQ_API_KEY,
      }),
    );
  }
  // Any OpenAI-compatible host: OpenRouter, Gemini's compatibility endpoint, a second
  // Groq key. A free tier's per-minute limit is what a live demo meets first.
  if (env.LLM_FALLBACK_BASE_URL && env.LLM_FALLBACK_MODEL) {
    list.push(
      new OpenAiCompatibleProvider({
        name: env.LLM_FALLBACK_NAME ?? 'fallback',
        baseUrl: env.LLM_FALLBACK_BASE_URL,
        model: env.LLM_FALLBACK_MODEL,
        ...(env.LLM_FALLBACK_API_KEY ? { apiKey: env.LLM_FALLBACK_API_KEY } : {}),
      }),
    );
  }
  if (env.OLLAMA_BASE_URL) {
    list.push(
      new OpenAiCompatibleProvider({
        name: 'ollama',
        baseUrl: env.OLLAMA_BASE_URL,
        model: env.OLLAMA_MODEL ?? 'llama3.1:8b',
      }),
    );
  }
  return list;
}

export function llmProviderNames(env: NodeJS.ProcessEnv): string[] {
  return providers(env).map((p) => p.name);
}

export function chooseLlm(
  env: NodeJS.ProcessEnv,
  onFailure?: (provider: string, err: unknown) => void,
): Llm | null {
  const list = providers(env);
  return list.length === 0 ? null : createRouter({ providers: list, ...(onFailure ? { onFailure } : {}) });
}
```

Append to `.env.example`:

```
# Live notes and meeting type. Tried in order; any subset works. None: no notes.
GROQ_MODEL=openai/gpt-oss-120b
# A second OpenAI-compatible host for when Groq's free tier runs out mid-meeting.
LLM_FALLBACK_NAME=openrouter
LLM_FALLBACK_BASE_URL=
LLM_FALLBACK_MODEL=
LLM_FALLBACK_API_KEY=
# Local, last resort: e.g. http://127.0.0.1:11434/v1
OLLAMA_BASE_URL=
OLLAMA_MODEL=llama3.1:8b
```

Run `pnpm install && pnpm -r build && pnpm exec vitest run apps/api/test/llm.test.ts` → 3 passed.

- [ ] **Step 3: Commit** `feat(api): choose the language models from the environment`.

---

### Task 3: Notes storage

**Files:** create `db/migrations/011_notes.sql`, `apps/api/src/db/notes.ts`, `apps/api/test/db/notes.test.ts`; modify `apps/api/src/db/meetings.ts` (and its test).

**Interfaces — Produces:**

```ts
// db/notes.ts
type MeetingNotes = Record<string, NoteBullet[]>;            // from @clausetrace/shared (Task 4 adds it; define the type locally here and switch to the shared import in Task 4)
readNotes(pool, meetingId): Promise<{ version: number; notes: MeetingNotes } | null>
saveNotes(pool, meetingId, version: number, notes: MeetingNotes): Promise<void>   // upsert; an older version never overwrites a newer one
saveOutcomes(pool, meetingId): Promise<{ decisions: number; actionItems: number }> // from the stored notes' `decisions` and `action_items` sections
// db/meetings.ts
setMeetingType(pool, id, type: PlaybookId, source: 'ai' | 'user', confidence: number | null): Promise<boolean>
// 'ai' changes nothing once a user has set the type; returns whether a row changed
```

To keep Tasks 3 and 4 independent, Task 3 defines `NoteBullet` locally in `db/notes.ts`:

```ts
export interface NoteBullet { text: string; segmentIds: string[]; owner?: string | null }
export type MeetingNotes = Record<string, NoteBullet[]>;
```

Task 4 moves these into `@clausetrace/shared` and replaces the local definitions with an import.

- [ ] **Step 1: Migration** `db/migrations/011_notes.sql`:

```sql
-- v2 step 3: rolling notes, and the decisions and action items memory is built from
-- (spec §5). segment_ids are transcript external ids, which are strings.
create table if not exists meeting_notes (
  meeting_id  uuid primary key references meetings(id) on delete cascade,
  version     int not null,
  notes       jsonb not null,
  updated_at  timestamptz not null default now()
);

create table if not exists decisions (
  id             uuid primary key default gen_random_uuid(),
  org_id         uuid not null references orgs(id) on delete cascade,
  meeting_id     uuid not null references meetings(id) on delete cascade,
  text           text not null,
  segment_ids    text[] not null default '{}',
  made_by        text null,
  superseded_by  uuid null references decisions(id) on delete set null,
  created_at     timestamptz not null default now(),
  unique (meeting_id, text)
);

create table if not exists action_items (
  id                 uuid primary key default gen_random_uuid(),
  org_id             uuid not null references orgs(id) on delete cascade,
  meeting_id         uuid not null references meetings(id) on delete cascade,
  text               text not null,
  owner              text null,
  due                date null,
  status             text not null default 'open' check (status in ('open', 'done')),
  closed_in_meeting  uuid null references meetings(id) on delete set null,
  segment_ids        text[] not null default '{}',
  created_at         timestamptz not null default now(),
  unique (meeting_id, text)
);

alter table meeting_notes enable row level security;
alter table decisions enable row level security;
alter table action_items enable row level security;

drop policy if exists meeting_notes_org_isolation on meeting_notes;
create policy meeting_notes_org_isolation on meeting_notes
  using (exists (
    select 1 from meetings m
    where m.id = meeting_notes.meeting_id
      and m.org_id = (current_setting('request.jwt.claims', true)::jsonb ->> 'org')::uuid
  ));

drop policy if exists decisions_org_isolation on decisions;
create policy decisions_org_isolation on decisions
  using (org_id = (current_setting('request.jwt.claims', true)::jsonb ->> 'org')::uuid);

drop policy if exists action_items_org_isolation on action_items;
create policy action_items_org_isolation on action_items
  using (org_id = (current_setting('request.jwt.claims', true)::jsonb ->> 'org')::uuid);
```

- [ ] **Step 2: Failing tests** `apps/api/test/db/notes.test.ts`, with setup copied from `test/db/meetings.test.ts` (`createPool`, `runMigrations`, `createOrg`):

```ts
const notes = (decision: string) => ({
  decisions: [{ text: decision, segmentIds: ['s1'] }],
  action_items: [{ text: 'Write the migration', segmentIds: ['s2'], owner: 'Priya' }],
  topics: [{ text: 'Storage', segmentIds: ['s1'] }],
});

it('reads back the notes it saved', async () => {
  const id = await createMeeting(pool, { orgId, title: 'n', severity: 'SEV-3' });
  await saveNotes(pool, id, 1, notes('Use Postgres'));
  expect(await readNotes(pool, id)).toEqual({ version: 1, notes: notes('Use Postgres') });
});

it('never lets an older version overwrite a newer one', async () => {
  const id = await createMeeting(pool, { orgId, title: 'n', severity: 'SEV-3' });
  await saveNotes(pool, id, 2, notes('newer'));
  await saveNotes(pool, id, 1, notes('older'));
  expect((await readNotes(pool, id))!.notes.decisions![0]!.text).toBe('newer');
});

it('is null for a meeting with no notes yet', async () => {
  const id = await createMeeting(pool, { orgId, title: 'n', severity: 'SEV-3' });
  expect(await readNotes(pool, id)).toBeNull();
});

it('stores the final decisions and action items once, however often it runs', async () => {
  const id = await createMeeting(pool, { orgId, title: 'n', severity: 'SEV-3' });
  await saveNotes(pool, id, 1, notes('Use Postgres'));
  expect(await saveOutcomes(pool, id)).toEqual({ decisions: 1, actionItems: 1 });
  expect(await saveOutcomes(pool, id)).toEqual({ decisions: 0, actionItems: 0 });
  const { rows } = await pool.query('select owner, status, segment_ids from action_items where meeting_id = $1', [id]);
  expect(rows).toEqual([{ owner: 'Priya', status: 'open', segment_ids: ['s2'] }]);
});
```

Append to `test/db/meetings.test.ts`:

```ts
it('lets the classifier set the type until a person has', async () => {
  const id = await createMeeting(pool, { orgId, title: 't', severity: 'SEV-3' });
  expect(await setMeetingType(pool, id, 'planning', 'ai', 0.8)).toBe(true);
  expect(await setMeetingType(pool, id, 'standup', 'user', null)).toBe(true);
  expect(await setMeetingType(pool, id, 'incident', 'ai', 0.99)).toBe(false);
  const row = await getMeeting(pool, id);
  expect([row?.type, row?.typeSource]).toEqual(['standup', 'user']);
});
```

Run both → FAIL.

- [ ] **Step 3: Implement** `apps/api/src/db/notes.ts`:

```ts
import type { Pool } from 'pg';

export interface NoteBullet {
  text: string;
  segmentIds: string[];
  owner?: string | null;
}
export type MeetingNotes = Record<string, NoteBullet[]>;

export async function readNotes(
  pool: Pool,
  meetingId: string,
): Promise<{ version: number; notes: MeetingNotes } | null> {
  const { rows } = await pool.query<{ version: number; notes: MeetingNotes }>(
    'select version, notes from meeting_notes where meeting_id = $1',
    [meetingId],
  );
  return rows[0] ?? null;
}

/** The `where` makes a late, slower update a no-op instead of a step backwards. */
export async function saveNotes(
  pool: Pool,
  meetingId: string,
  version: number,
  notes: MeetingNotes,
): Promise<void> {
  await pool.query(
    `insert into meeting_notes (meeting_id, version, notes) values ($1, $2, $3::jsonb)
     on conflict (meeting_id) do update
       set version = excluded.version, notes = excluded.notes, updated_at = now()
       where meeting_notes.version < excluded.version`,
    [meetingId, version, JSON.stringify(notes)],
  );
}

/** Run at close. Unique (meeting_id, text) makes a redelivered close a no-op. */
export async function saveOutcomes(
  pool: Pool,
  meetingId: string,
): Promise<{ decisions: number; actionItems: number }> {
  const stored = await readNotes(pool, meetingId);
  if (stored === null) return { decisions: 0, actionItems: 0 };
  let decisions = 0;
  let actionItems = 0;
  for (const d of stored.notes.decisions ?? []) {
    const r = await pool.query(
      `insert into decisions (org_id, meeting_id, text, segment_ids)
       select org_id, id, $2, $3 from meetings where id = $1
       on conflict (meeting_id, text) do nothing`,
      [meetingId, d.text, d.segmentIds],
    );
    decisions += r.rowCount ?? 0;
  }
  for (const a of stored.notes.action_items ?? []) {
    const r = await pool.query(
      `insert into action_items (org_id, meeting_id, text, owner, segment_ids)
       select org_id, id, $2, $3, $4 from meetings where id = $1
       on conflict (meeting_id, text) do nothing`,
      [meetingId, a.text, a.owner ?? null, a.segmentIds],
    );
    actionItems += r.rowCount ?? 0;
  }
  return { decisions, actionItems };
}
```

Append to `apps/api/src/db/meetings.ts`:

```ts
/** A person's choice is final: the classifier may only revise its own guesses. */
export async function setMeetingType(
  pool: Pool,
  id: string,
  type: PlaybookId,
  source: 'ai' | 'user',
  confidence: number | null,
): Promise<boolean> {
  const { rowCount } = await pool.query(
    source === 'user'
      ? `update meetings set type = $2, type_source = 'user', type_confidence = null where id = $1`
      : `update meetings set type = $2, type_source = 'ai', type_confidence = $3
          where id = $1 and type_source = 'ai'`,
    source === 'user' ? [id, type] : [id, type, confidence],
  );
  return (rowCount ?? 0) > 0;
}
```

Run `pnpm exec vitest run apps/api/test/db` → all pass.

- [ ] **Step 4: Commit** `feat(api): store rolling notes, and decisions and action items at close`.

---

### Task 4: Events for notes and meeting type

**Files:**
- `packages/shared/src/events.ts` (+ `packages/shared/test/events.test.ts`), `packages/shared/package.json` (add `"@clausetrace/playbooks": "workspace:*"`)
- `apps/api/src/db/notes.ts` (import the shared types)
- `apps/web/src/store/meetingStore.ts` (+ `apps/web/test/meetingStore.test.ts`)

**Interfaces — Produces:**

```ts
NoteBulletSchema / NoteBullet: { text: string; segmentIds: string[] (min 1); owner?: string | null }
MeetingNotesSchema / MeetingNotes: Record<string, NoteBullet[]>
NotesUpdateEvent: { type: 'notes:update'; meetingId; seq; version: number; notes: MeetingNotes }
MeetingTypeEvent: { type: 'meeting:type'; meetingId; seq; meetingType: PlaybookId; source: 'ai' | 'user'; confidence: number | null; reason: string | null }
// web store additions
notes: { version: number; sections: MeetingNotes } | null
meetingType: { type: PlaybookId; source: 'ai' | 'user'; confidence: number | null; reason: string | null } | null
```

- [ ] **Step 1: Failing tests.** In `packages/shared/test/events.test.ts`, add (reusing the file's existing uuid constant, or `'3f8a1c2e-0000-4000-8000-000000000001'`):

```ts
it('accepts a notes update whose bullets cite the transcript', () => {
  expect(
    ServerEventSchema.safeParse({
      type: 'notes:update', meetingId: ID, seq: '1-0', version: 3,
      notes: { decisions: [{ text: 'Use Postgres', segmentIds: ['s1'] }] },
    }).success,
  ).toBe(true);
});

it('rejects a bullet with no citation', () => {
  expect(
    ServerEventSchema.safeParse({
      type: 'notes:update', meetingId: ID, seq: '1-0', version: 1,
      notes: { decisions: [{ text: 'Use Postgres', segmentIds: [] }] },
    }).success,
  ).toBe(false);
});

it('accepts a meeting type only from the playbooks', () => {
  const event = { type: 'meeting:type', meetingId: ID, seq: '1-0', source: 'ai', confidence: 0.8, reason: 'r' };
  expect(ServerEventSchema.safeParse({ ...event, meetingType: 'planning' }).success).toBe(true);
  expect(ServerEventSchema.safeParse({ ...event, meetingType: 'retro' }).success).toBe(false);
});
```

In `apps/web/test/meetingStore.test.ts`, add (using the file's existing helpers for a base state; `emptyState()` is exported):

```ts
it('keeps the newest notes and ignores an older version arriving late', () => {
  const update = (version: number, text: string): ServerEvent => ({
    type: 'notes:update', meetingId: ID, seq: `${version}-0`, version,
    notes: { decisions: [{ text, segmentIds: ['s1'] }] },
  });
  const state = [update(2, 'newer'), update(1, 'older')].reduce(applyEvent, emptyState());
  expect(state.notes?.sections.decisions?.[0]?.text).toBe('newer');
});

it('records the meeting type with its source and confidence', () => {
  const state = applyEvent(emptyState(), {
    type: 'meeting:type', meetingId: ID, seq: '1-0',
    meetingType: 'standup', source: 'ai', confidence: 0.9, reason: 'round of updates',
  });
  expect(state.meetingType).toEqual({ type: 'standup', source: 'ai', confidence: 0.9, reason: 'round of updates' });
});
```

Run the shared and web tests → FAIL.

- [ ] **Step 2: Implement.** In `packages/shared/src/events.ts`, add `import { PLAYBOOK_IDS } from '@clausetrace/playbooks';` and, before `ServerEventSchema`:

```ts
/** A bullet must name the transcript lines it rests on (spec §7): no citation, no bullet. */
export const NoteBulletSchema = z.object({
  text: z.string().min(1),
  segmentIds: z.array(z.string().min(1)).min(1),
  owner: z.string().nullable().optional(),
});
export type NoteBullet = z.infer<typeof NoteBulletSchema>;

/** Keyed by the playbook's section keys. */
export const MeetingNotesSchema = z.record(z.string(), z.array(NoteBulletSchema));
export type MeetingNotes = z.infer<typeof MeetingNotesSchema>;

/** Replace semantics: each version is the whole set of notes, not a delta. */
export const NotesUpdateEventSchema = z.object({
  type: z.literal('notes:update'),
  meetingId: z.string().uuid(),
  seq: z.string().min(1),
  version: z.number().int().min(1),
  notes: MeetingNotesSchema,
});
export type NotesUpdateEvent = z.infer<typeof NotesUpdateEventSchema>;

export const MeetingTypeEventSchema = z.object({
  type: z.literal('meeting:type'),
  meetingId: z.string().uuid(),
  seq: z.string().min(1),
  meetingType: z.enum(PLAYBOOK_IDS),
  source: z.enum(['ai', 'user']),
  confidence: z.number().min(0).max(1).nullable(),
  reason: z.string().nullable(),
});
export type MeetingTypeEvent = z.infer<typeof MeetingTypeEventSchema>;
```

Add both schemas to the `ServerEventSchema` union. Add `"@clausetrace/playbooks": "workspace:*"` to `packages/shared/package.json`'s dependencies, creating the field if it is absent. Run `pnpm install`.

In `apps/api/src/db/notes.ts`, replace the local `NoteBullet`/`MeetingNotes` definitions with `import type { MeetingNotes } from '@clausetrace/shared';` and `export type { MeetingNotes };`.

In `apps/web/src/store/meetingStore.ts`:
- Import `MeetingNotes` and `PlaybookId`: the first from `@clausetrace/shared`, the second as a type from `@clausetrace/playbooks`. Add `"@clausetrace/playbooks": "workspace:*"` to `apps/web/package.json` as one line.
- Add to the state interface:

```ts
  /** The latest whole notes. Replace semantics, newest version wins. */
  notes: { version: number; sections: MeetingNotes } | null;
  meetingType: { type: PlaybookId; source: 'ai' | 'user'; confidence: number | null; reason: string | null } | null;
```

- Set `notes: null, meetingType: null` in `emptyState()`, and add these cases to `applyEvent`:

```ts
    case 'notes:update':
      // An update computed earlier can land later; the version, not arrival order, decides.
      return state.notes !== null && state.notes.version >= event.version
        ? { ...state, lastSeq }
        : { ...state, notes: { version: event.version, sections: event.notes }, lastSeq };

    case 'meeting:type':
      return {
        ...state,
        meetingType: {
          type: event.meetingType,
          source: event.source,
          confidence: event.confidence,
          reason: event.reason,
        },
        lastSeq,
      };
```

- [ ] **Step 3: Verify.** `pnpm -r build && pnpm -r typecheck && pnpm exec vitest run packages/shared apps/web apps/api/test/db/notes.test.ts` → all pass.

- [ ] **Step 4: Commit** `feat(shared): notes and meeting-type events, and the dashboard reducer for them`.

---

### Task 5: The notes engine

**Files:** create `apps/api/src/pipeline/notes.ts` and `apps/api/test/pipeline/notes.test.ts`.

**Interfaces — Produces:**

```ts
export interface NotesEngineDeps {
  meetingId: string;
  llm: Llm;
  playbook: () => Promise<Playbook>;              // read per update: the type can change mid-meeting
  initial?: { version: number; notes: MeetingNotes } | null;
  save: (version: number, notes: MeetingNotes) => Promise<void>;
  emit: (event: NotesUpdateEvent) => void;
  everySegments?: number;  // 8
  everyMs?: number;        // 30_000
  maxMs?: number;          // 60_000
  now?: () => number;
  onError?: (err: unknown) => void;
}
export interface NotesEngine {
  add(segment: TranscriptSegmentEvent): void;     // finals only; interims ignored
  tick(): Promise<void>;                          // timer entry point: updates if the interval has passed and lines are waiting
  flush(): Promise<void>;                         // update now if anything is pending (used at close)
  readonly intervalMs: number;
}
export function createNotesEngine(deps: NotesEngineDeps): NotesEngine;
```

The engine owns no timer: `index.ts` calls `tick()` every 5 s. That keeps the engine deterministic under test, with an injected `now`.

- [ ] **Step 1: Failing tests** `apps/api/test/pipeline/notes.test.ts`:

```ts
import { describe, it, expect } from 'vitest';
import { FakeLlm } from '@clausetrace/llm';
import { PLAYBOOKS } from '@clausetrace/playbooks';
import type { NotesUpdateEvent, TranscriptSegmentEvent, MeetingNotes } from '@clausetrace/shared';
import { createNotesEngine } from '../../src/pipeline/notes.js';

const ID = '3f8a1c2e-0000-4000-8000-000000000301';
let n = 0;
const seg = (text: string, isFinal = true): TranscriptSegmentEvent => ({
  type: 'transcript:segment', meetingId: ID, seq: `${++n}-0`, segmentId: `s${n}`,
  speaker: 'Priya', text, isFinal, ts: '2026-10-16T10:00:00.000Z',
});

function setup(llm: FakeLlm, opts: { everySegments?: number } = {}) {
  let clock = 0;
  const saved: Array<[number, MeetingNotes]> = [];
  const events: NotesUpdateEvent[] = [];
  const errors: unknown[] = [];
  const engine = createNotesEngine({
    meetingId: ID,
    llm,
    playbook: async () => PLAYBOOKS.planning,
    save: async (v, notes) => void saved.push([v, notes]),
    emit: (e) => events.push(e),
    now: () => clock,
    onError: (e) => errors.push(e),
    ...opts,
  });
  return { engine, saved, events, errors, advance: (ms: number) => (clock += ms) };
}

describe('notes engine', () => {
  it('updates after eight final lines, citing them', async () => {
    n = 0;
    const llm = new FakeLlm().reply('notes', {
      sections: { decisions: [{ text: 'Use Postgres', segmentIds: ['s2'] }] },
    });
    const { engine, events, saved } = setup(llm);
    for (let i = 0; i < 8; i++) engine.add(seg(`line ${i}`));
    await engine.tick();
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ type: 'notes:update', meetingId: ID, version: 1 });
    expect(events[0]!.notes.decisions).toEqual([{ text: 'Use Postgres', segmentIds: ['s2'] }]);
    expect(saved[0]![0]).toBe(1);
    expect(llm.calls[0]!.messages.at(-1)!.content).toContain('[s1] Priya: line 0');
  });

  it('ignores interim lines', async () => {
    n = 0;
    const { engine } = setup(new FakeLlm());
    for (let i = 0; i < 8; i++) engine.add(seg(`interim ${i}`, false));
    await engine.flush();
    expect(engine.intervalMs).toBe(30_000);
  });

  it('updates on the interval when fewer than eight lines are waiting', async () => {
    n = 0;
    const llm = new FakeLlm().reply('notes', { sections: { topics: [{ text: 'Storage', segmentIds: ['s1'] }] } });
    const { engine, events, advance } = setup(llm);
    engine.add(seg('we need storage'));
    await engine.tick();
    expect(events).toHaveLength(0);
    advance(30_000);
    await engine.tick();
    expect(events).toHaveLength(1);
  });

  it('drops a bullet with no valid citation and strips ids that are not transcript lines', async () => {
    n = 0;
    const llm = new FakeLlm().reply('notes', {
      sections: {
        decisions: [
          { text: 'Invented', segmentIds: ['s99'] },
          { text: 'Real', segmentIds: ['s1', 's42'] },
        ],
        not_a_section: [{ text: 'x', segmentIds: ['s1'] }],
      },
    });
    const { engine, events } = setup(llm);
    engine.add(seg('we will use postgres'));
    await engine.flush();
    expect(events[0]!.notes.decisions).toEqual([{ text: 'Real', segmentIds: ['s1'] }]);
    expect(events[0]!.notes.not_a_section).toBeUndefined();
    expect(Object.keys(events[0]!.notes).sort()).toEqual(PLAYBOOKS.planning.sections.map((s) => s.key).sort());
  });

  it('keeps the lines for the next try and backs off when the model is unavailable', async () => {
    n = 0;
    const llm = new FakeLlm().reply('notes', new Error('down'), {
      sections: { topics: [{ text: 'Both lines', segmentIds: ['s1', 's2'] }] },
    });
    const { engine, events, errors, advance } = setup(llm);
    engine.add(seg('first'));
    await engine.flush();
    expect(errors).toHaveLength(1);
    expect(engine.intervalMs).toBe(60_000);
    engine.add(seg('second'));
    advance(60_000);
    await engine.tick();
    expect(events[0]!.notes.topics).toEqual([{ text: 'Both lines', segmentIds: ['s1', 's2'] }]);
    expect(engine.intervalMs).toBe(30_000);
    expect(llm.calls[1]!.messages.at(-1)!.content).toContain('[s1] Priya: first');
  });

  it('sends the current notes with each update so they roll forward', async () => {
    n = 0;
    const llm = new FakeLlm().reply('notes', { sections: { topics: [{ text: 'Storage', segmentIds: ['s1'] }] } });
    const { engine } = setup(llm, { everySegments: 1 });
    engine.add(seg('storage'));
    await engine.tick();
    llm.reply('notes', { sections: {} });
    engine.add(seg('more'));
    await engine.tick();
    expect(llm.calls[1]!.messages.at(-1)!.content).toContain('"Storage"');
  });
});
```

Run → FAIL.

- [ ] **Step 2: Implement** `apps/api/src/pipeline/notes.ts`:

```ts
import { z } from 'zod';
import { completeJson, type Llm } from '@clausetrace/llm';
import type { Playbook } from '@clausetrace/playbooks';
import type { MeetingNotes, NotesUpdateEvent, TranscriptSegmentEvent } from '@clausetrace/shared';

export interface NotesEngineDeps {
  meetingId: string;
  llm: Llm;
  playbook: () => Promise<Playbook>;
  initial?: { version: number; notes: MeetingNotes } | null;
  save: (version: number, notes: MeetingNotes) => Promise<void>;
  emit: (event: NotesUpdateEvent) => void;
  everySegments?: number;
  everyMs?: number;
  maxMs?: number;
  now?: () => number;
  onError?: (err: unknown) => void;
}

export interface NotesEngine {
  add(segment: TranscriptSegmentEvent): void;
  tick(): Promise<void>;
  flush(): Promise<void>;
  readonly intervalMs: number;
}

const AnswerSchema = z.object({
  sections: z.record(
    z.string(),
    z.array(
      z.object({
        text: z.string().min(1),
        segmentIds: z.array(z.string()),
        owner: z.string().nullable().optional(),
      }),
    ),
  ),
});

function systemPrompt(playbook: Playbook): string {
  const sections = playbook.sections.map((s) => `- ${s.key} (${s.title}): ${s.hint}`).join('\n');
  return [
    `You keep the live notes of a ${playbook.label.toLowerCase()} meeting while it happens.`,
    'You get the current notes and the newest transcript lines, each prefixed with its id in brackets.',
    'Return the complete updated notes as JSON: {"sections": {"<key>": [{"text", "segmentIds", "owner"}]}}.',
    `Use only these section keys:\n${sections}`,
    'Keep every bullet from the current notes that is still true; add what the new lines establish; merge duplicates.',
    'Every bullet cites the ids of the lines it comes from in segmentIds. Never write anything the lines do not say.',
    'owner is the person who will do an action item, or null. Write bullets as short plain sentences.',
  ].join('\n');
}

export function createNotesEngine(deps: NotesEngineDeps): NotesEngine {
  const everySegments = deps.everySegments ?? 8;
  const everyMs = deps.everyMs ?? 30_000;
  const maxMs = deps.maxMs ?? 60_000;
  const now = deps.now ?? Date.now;

  let pending: TranscriptSegmentEvent[] = [];
  const known = new Set<string>();
  let notes: MeetingNotes = deps.initial?.notes ?? {};
  let version = deps.initial?.version ?? 0;
  let interval = everyMs;
  let lastRun = now();
  let running: Promise<void> | null = null;

  async function update(): Promise<void> {
    if (pending.length === 0) return;
    const batch = pending;
    pending = [];
    lastRun = now();
    try {
      const playbook = await deps.playbook();
      const lines = batch.map((s) => `[${s.segmentId}] ${s.speaker ?? 'Unknown'}: ${s.text}`).join('\n');
      const { value } = await completeJson(
        deps.llm,
        {
          tag: 'notes',
          maxTokens: 1500,
          messages: [
            { role: 'system', content: systemPrompt(playbook) },
            {
              role: 'user',
              content: `Current notes:\n${JSON.stringify(notes)}\n\nNew transcript lines:\n${lines}`,
            },
          ],
        },
        AnswerSchema,
      );

      // The citation guard: ids are checked against what was actually said here.
      const next: MeetingNotes = {};
      for (const section of playbook.sections) {
        next[section.key] = (value.sections[section.key] ?? [])
          .map((b) => ({ ...b, segmentIds: b.segmentIds.filter((id) => known.has(id)) }))
          .filter((b) => b.segmentIds.length > 0)
          .map((b) => (b.owner === undefined ? { text: b.text, segmentIds: b.segmentIds } : b));
      }

      notes = next;
      version += 1;
      interval = everyMs;
      await deps.save(version, notes);
      deps.emit({
        type: 'notes:update',
        meetingId: deps.meetingId,
        seq: `${now()}-0`,
        version,
        notes,
      });
    } catch (err: unknown) {
      // The lines are not lost: they go back in front of anything newer, and the
      // interval stretches so a rate-limited provider gets room to recover.
      pending = [...batch, ...pending];
      interval = Math.min(interval * 2, maxMs);
      deps.onError?.(err);
    }
  }

  function run(): Promise<void> {
    running ??= update().finally(() => {
      running = null;
    });
    return running;
  }

  return {
    add(segment) {
      if (!segment.isFinal) return;
      known.add(segment.segmentId);
      pending.push(segment);
    },
    async tick() {
      if (running) return;
      if (pending.length >= everySegments || (pending.length > 0 && now() - lastRun >= interval)) {
        await run();
      }
    },
    async flush() {
      if (running) await running;
      await run();
    },
    get intervalMs() {
      return interval;
    },
  };
}
```

Add `"@clausetrace/playbooks": "workspace:*"` to `apps/api/package.json` if it is not already there (Task 3 of step 2 added it). Add `zod` only if the api does not already depend on it (it does).

Run `pnpm -r build && pnpm exec vitest run apps/api/test/pipeline/notes.test.ts` → 6 passed.

- [ ] **Step 3: Commit** `feat(api): the notes engine — rolling, cited notes in the playbook's sections`.

---

### Task 6: The type classifier

**Files:** create `apps/api/src/pipeline/classify.ts` and `apps/api/test/pipeline/classify.test.ts`.

**Interfaces — Produces:**

```ts
export interface ClassifierDeps {
  meetingId: string;
  llm: Llm;
  currentSource: () => Promise<'ai' | 'user'>;
  setType: (type: PlaybookId, confidence: number) => Promise<boolean>;  // false: a person got there first
  emit: (event: MeetingTypeEvent) => void;
  firstAfterMs?: number;  // 60_000
  minWords?: number;      // 40
  recheckAfterMs?: number; // 180_000
  confident?: number;     // 0.7
  now?: () => number;
  onError?: (err: unknown) => void;
}
export interface Classifier { add(segment: TranscriptSegmentEvent): Promise<void> }
export function createClassifier(deps: ClassifierDeps): Classifier;
```

- [ ] **Step 1: Failing tests** `apps/api/test/pipeline/classify.test.ts`:

```ts
import { describe, it, expect } from 'vitest';
import { FakeLlm } from '@clausetrace/llm';
import type { MeetingTypeEvent, TranscriptSegmentEvent } from '@clausetrace/shared';
import { createClassifier } from '../../src/pipeline/classify.js';

const ID = '3f8a1c2e-0000-4000-8000-000000000302';
const TEN_WORDS = 'one two three four five six seven eight nine ten';
let n = 0;
const seg = (text = TEN_WORDS): TranscriptSegmentEvent => ({
  type: 'transcript:segment', meetingId: ID, seq: `${++n}-0`, segmentId: `s${n}`,
  speaker: 'Dev', text, isFinal: true, ts: '2026-10-16T10:00:00.000Z',
});

function setup(llm: FakeLlm, source: 'ai' | 'user' = 'ai') {
  let clock = 0;
  const set: Array<[string, number]> = [];
  const events: MeetingTypeEvent[] = [];
  const c = createClassifier({
    meetingId: ID,
    llm,
    currentSource: async () => source,
    setType: async (t, conf) => (set.push([t, conf]), true),
    emit: (e) => events.push(e),
    now: () => clock,
  });
  return { c, set, events, at: (ms: number) => (clock = ms) };
}

describe('type classifier', () => {
  it('waits for a minute and forty words, then names the type with its reason', async () => {
    const llm = new FakeLlm().reply('classify', { type: 'standup', confidence: 0.9, reason: 'Each person gives an update.' });
    const { c, set, events, at } = setup(llm);
    await c.add(seg());
    at(59_000);
    for (let i = 0; i < 4; i++) await c.add(seg());
    expect(llm.calls).toHaveLength(0);
    at(61_000);
    await c.add(seg());
    expect(set).toEqual([['standup', 0.9]]);
    expect(events[0]).toMatchObject({ type: 'meeting:type', meetingType: 'standup', source: 'ai', confidence: 0.9, reason: 'Each person gives an update.' });
  });

  it('checks again at three minutes when it was unsure, and not again after that', async () => {
    const llm = new FakeLlm().reply(
      'classify',
      { type: 'brainstorm', confidence: 0.5, reason: 'r1' },
      { type: 'planning', confidence: 0.85, reason: 'r2' },
    );
    const { c, set, at } = setup(llm);
    await c.add(seg());
    at(61_000);
    for (let i = 0; i < 4; i++) await c.add(seg());
    at(181_000);
    await c.add(seg());
    at(400_000);
    await c.add(seg());
    expect(set.map(([t]) => t)).toEqual(['brainstorm', 'planning']);
    expect(llm.calls).toHaveLength(2);
  });

  it('never runs when a person already chose the type', async () => {
    const llm = new FakeLlm();
    const { c, at } = setup(llm, 'user');
    await c.add(seg());
    at(61_000);
    for (let i = 0; i < 4; i++) await c.add(seg());
    expect(llm.calls).toHaveLength(0);
  });

  it('tries again on the next line after a failure', async () => {
    const llm = new FakeLlm().reply('classify', new Error('down'), { type: 'incident', confidence: 0.95, reason: 'Outage.' });
    const { c, set, at } = setup(llm);
    await c.add(seg());
    at(61_000);
    for (let i = 0; i < 4; i++) await c.add(seg());
    await c.add(seg());
    expect(set).toEqual([['incident', 0.95]]);
  });
});
```

Run → FAIL.

- [ ] **Step 2: Implement** `apps/api/src/pipeline/classify.ts`:

```ts
import { z } from 'zod';
import { completeJson, type Llm } from '@clausetrace/llm';
import { PLAYBOOKS, PLAYBOOK_IDS, type PlaybookId } from '@clausetrace/playbooks';
import type { MeetingTypeEvent, TranscriptSegmentEvent } from '@clausetrace/shared';

export interface ClassifierDeps {
  meetingId: string;
  llm: Llm;
  currentSource: () => Promise<'ai' | 'user'>;
  setType: (type: PlaybookId, confidence: number) => Promise<boolean>;
  emit: (event: MeetingTypeEvent) => void;
  firstAfterMs?: number;
  minWords?: number;
  recheckAfterMs?: number;
  confident?: number;
  now?: () => number;
  onError?: (err: unknown) => void;
}

export interface Classifier {
  add(segment: TranscriptSegmentEvent): Promise<void>;
}

const AnswerSchema = z.object({
  type: z.enum(PLAYBOOK_IDS),
  confidence: z.number().min(0).max(1),
  reason: z.string().min(1),
});

const SYSTEM_PROMPT = [
  'You decide what kind of meeting this is from how it opens.',
  ...PLAYBOOK_IDS.map((id) => `- ${id}: ${PLAYBOOKS[id].description}`),
  'Reply with JSON: {"type", "confidence" (0 to 1), "reason" (one short sentence a participant would recognise)}.',
].join('\n');

export function createClassifier(deps: ClassifierDeps): Classifier {
  const firstAfterMs = deps.firstAfterMs ?? 60_000;
  const minWords = deps.minWords ?? 40;
  const recheckAfterMs = deps.recheckAfterMs ?? 180_000;
  const confident = deps.confident ?? 0.7;
  const now = deps.now ?? Date.now;

  const lines: string[] = [];
  let words = 0;
  let startedAt: number | null = null;
  let runs = 0;
  let lastConfidence = 0;
  let done = false;
  let busy = false;

  async function classify(): Promise<void> {
    busy = true;
    try {
      if ((await deps.currentSource()) === 'user') {
        done = true;
        return;
      }
      const { value } = await completeJson(
        deps.llm,
        {
          tag: 'classify',
          maxTokens: 200,
          messages: [
            { role: 'system', content: SYSTEM_PROMPT },
            { role: 'user', content: lines.join('\n') },
          ],
        },
        AnswerSchema,
      );
      runs += 1;
      lastConfidence = value.confidence;
      if (value.confidence >= confident || runs >= 2) done = true;
      // False means a person chose while the model was thinking; their choice stands.
      if (!(await deps.setType(value.type, value.confidence))) {
        done = true;
        return;
      }
      deps.emit({
        type: 'meeting:type',
        meetingId: deps.meetingId,
        seq: `${now()}-0`,
        meetingType: value.type,
        source: 'ai',
        confidence: value.confidence,
        reason: value.reason,
      });
    } catch (err: unknown) {
      deps.onError?.(err);
    } finally {
      busy = false;
    }
  }

  return {
    async add(segment) {
      if (!segment.isFinal || done) return;
      startedAt ??= now();
      lines.push(`${segment.speaker ?? 'Unknown'}: ${segment.text}`);
      words += segment.text.split(/\s+/).filter(Boolean).length;
      if (busy) return;
      const elapsed = now() - startedAt;
      const due =
        runs === 0
          ? elapsed >= firstAfterMs && words >= minWords
          : lastConfidence < confident && elapsed >= recheckAfterMs;
      if (due) await classify();
    },
  };
}
```

Run `pnpm exec vitest run apps/api/test/pipeline/classify.test.ts` → 4 passed.

- [ ] **Step 3: Commit** `feat(api): the meeting-type classifier — names the meeting, defers to people`.

---

### Task 7: Changing the type, catching up, and wiring

**Files:**
- `apps/api/src/server.ts`, `apps/api/test/meetings-endpoint.test.ts`
- `apps/api/src/db/snapshot.ts`, `apps/api/src/socket/gateway.ts` (+ their tests)
- `apps/api/src/index.ts`

**Interfaces — Produces:**
- `PATCH /api/meetings/:id/type` with body `{ type: PlaybookId }` → 200 `{ id, type, typeSource: 'user' }`. Unknown type → 400; unknown meeting → 404.
- `ServerDeps.onMeetingTypeChanged?: (meetingId: string, type: PlaybookId) => void`.
- `MeetingSnapshot` gains `notes: NotesUpdateEvent | null` and `meetingType: MeetingTypeEvent | null`. The gateway emits them right after `meeting:state`.

- [ ] **Step 1: Failing endpoint tests.** Append to `apps/api/test/meetings-endpoint.test.ts`:

```ts
describe('PATCH /api/meetings/:id/type', () => {
  it('records a person’s choice and tells the room', async () => {
    const seen: Array<[string, string]> = [];
    const app = createServer({ pool, onMeetingTypeChanged: (id, t) => seen.push([id, t]) });
    const { body } = await request(app).post('/api/meetings').send({ orgId, title: 'x' });
    const res = await request(app).patch(`/api/meetings/${body.id}/type`).send({ type: 'planning' });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ id: body.id, type: 'planning', typeSource: 'user' });
    expect(seen).toEqual([[body.id, 'planning']]);
  });

  it('refuses a type no playbook declares', async () => {
    const app = createServer({ pool });
    const { body } = await request(app).post('/api/meetings').send({ orgId, title: 'x' });
    expect((await request(app).patch(`/api/meetings/${body.id}/type`).send({ type: 'retro' })).status).toBe(400);
  });

  it('is 404 for a meeting that does not exist', async () => {
    const res = await request(createServer({ pool }))
      .patch('/api/meetings/3f8a1c2e-0000-4000-8000-0000000000ee/type')
      .send({ type: 'planning' });
    expect(res.status).toBe(404);
  });
});
```

Run → FAIL.

- [ ] **Step 2: Implement the endpoint** in `apps/api/src/server.ts`. Import `setMeetingType` from `./db/meetings.js` and `type PlaybookId` from `@clausetrace/playbooks`. Add `onMeetingTypeChanged?: (meetingId: string, type: PlaybookId) => void;` to the server deps interface, next to `onMeetingClosed`. Inside the `if (deps.pool)` block, after the `GET /api/meetings/:id` route:

```ts
    const SetTypeSchema = z.object({ type: z.enum(PLAYBOOK_IDS) });

    app.patch('/api/meetings/:id/type', (req, res) => {
      const parsed = SetTypeSchema.safeParse(req.body);
      if (!parsed.success || !UUID.test(req.params.id)) {
        res.status(400).json({ error: 'invalid_body' });
        return;
      }
      const id = req.params.id;
      void (async () => {
        if (!visible(req, await getMeeting(pool, id))) {
          res.status(404).json({ error: 'not_found' });
          return;
        }
        await setMeetingType(pool, id, parsed.data.type, 'user', null);
        deps.onMeetingTypeChanged?.(id, parsed.data.type);
        res.json({ id, type: parsed.data.type, typeSource: 'user' });
      })().catch(() => res.status(500).json({ error: 'set_type_failed' }));
    });
```

Check that the CORS middleware's allowed methods include `PATCH` (`grep -n "Access-Control-Allow-Methods\|methods" apps/api/src/server.ts`). If it lists methods, add `PATCH`.

Run the endpoint tests → pass.

- [ ] **Step 3: Snapshot.** In `apps/api/src/socket/gateway.ts`, extend `MeetingSnapshot`:

```ts
export interface MeetingSnapshot {
  state: IncidentStateEvent | null;
  entities: EntityExtractedEvent[];
  matches: MatchHistoricalEvent | null;
  notes: NotesUpdateEvent | null;
  meetingType: MeetingTypeEvent | null;
}
```

Also in the gateway, directly after `if (snapshot?.state) socket.emit('meeting:state', snapshot.state);`, add:

```ts
        if (snapshot?.meetingType) socket.emit('meeting:type', snapshot.meetingType);
        if (snapshot?.notes) socket.emit('notes:update', snapshot.notes);
```

In `apps/web/src/socket/client.ts`, register the two new event names wherever the existing names (`'match:historical'` and the rest) are listed for `enqueue`.

In `apps/api/src/db/snapshot.ts`, build the two events:
- **Notes:** call `readNotes`, then use `seq: SNAPSHOT_SEQ(entities.length + 1)`.
- **Type:** read `type`, `type_source` and `type_confidence` with `select type, type_source, type_confidence from meetings where id = $1`, then use `seq: SNAPSHOT_SEQ(entities.length + 2)` and `reason: null`.

Return the result as `{ state: stateEvent, entities, matches: lastMatches, notes, meetingType }`, and include `notes: null, meetingType: null` in the early `state === null` return. Update any snapshot or gateway test that builds a `MeetingSnapshot` literal to include the two new fields. Then add a test to `apps/api/test/db/snapshot.test.ts`: a meeting with saved notes returns them as a `notes:update` event at that version, and returns `meetingType.meetingType` equal to the meeting's type.

- [ ] **Step 4: Wire it in `apps/api/src/index.ts`.**

1. Imports:

```ts
import { getPlaybook } from '@clausetrace/playbooks';
import { chooseLlm, llmProviderNames } from './llm.js';
import { createNotesEngine, type NotesEngine } from './pipeline/notes.js';
import { createClassifier, type Classifier } from './pipeline/classify.js';
import { readNotes, saveNotes, saveOutcomes } from './db/notes.js';
import { getMeeting, setMeetingType } from './db/meetings.js';
```

(Merge into the existing `./db/meetings.js` import if one exists.)

2. Below `const postmortemGenerator = …`:

```ts
const llm = chooseLlm(process.env, (provider, err) =>
  console.error(JSON.stringify({ msg: 'llm provider failed', provider }), err),
);
console.log(JSON.stringify({ msg: 'llm configured', providers: llmProviderNames(process.env) }));

const notesEngines = new Map<string, NotesEngine>();
const classifiers = new Map<string, Classifier>();

// The engines own no timers; one process-wide tick drives them all.
setInterval(() => {
  for (const engine of notesEngines.values()) void engine.tick();
}, 5_000).unref();
```

3. In `consume(meetingId)`, before `consumers.set(…)`:

```ts
  if (llm !== null) {
    void readNotes(pool, meetingId).then((initial) => {
      notesEngines.set(
        meetingId,
        createNotesEngine({
          meetingId,
          llm,
          initial,
          playbook: async () => getPlaybook((await getMeeting(pool, meetingId))?.type ?? 'brainstorm'),
          save: (version, notes) => saveNotes(pool, meetingId, version, notes),
          emit: broadcast,
          onError: (err) => console.error(JSON.stringify({ msg: 'notes update failed', meetingId }), err),
        }),
      );
    });
    classifiers.set(
      meetingId,
      createClassifier({
        meetingId,
        llm,
        currentSource: async () => (await getMeeting(pool, meetingId))?.typeSource ?? 'ai',
        setType: (type, confidence) => setMeetingType(pool, meetingId, type, 'ai', confidence),
        emit: broadcast,
        onError: (err) => console.error(JSON.stringify({ msg: 'classify failed', meetingId }), err),
      }),
    );
  }
```

Change the consumer's `onEvent: broadcast` to:

```ts
      onEvent: (event) => {
        broadcast(event);
        notesEngines.get(meetingId)?.add(event);
        void classifiers.get(meetingId)?.add(event);
      },
```

4. In `onMeetingClosed`, before `publishClosure`, make the final notes and outcomes land first:

```ts
      const engine = notesEngines.get(meetingId);
      notesEngines.delete(meetingId);
      classifiers.delete(meetingId);
      void (engine?.flush() ?? Promise.resolve())
        .then(() => saveOutcomes(pool, meetingId))
        .then((saved) => console.log(JSON.stringify({ msg: 'outcomes saved', meetingId, ...saved })))
        .catch((err: unknown) => console.error(JSON.stringify({ msg: 'outcomes failed', meetingId }), err));
```

5. In `createServer({…})`, add:

```ts
    onMeetingTypeChanged: (meetingId, type) =>
      broadcast({
        type: 'meeting:type',
        meetingId,
        seq: `${Date.now()}-0`,
        meetingType: type,
        source: 'user',
        confidence: null,
        reason: null,
      }),
```

6. In the gateway's `snapshot` dep: `meetingSnapshot(pool, meetingId, lastMatches.get(meetingId) ?? null)` stays as it is. The snapshot now reads notes and type itself.

- [ ] **Step 5: Verify.** `pnpm -r build && pnpm -r typecheck && pnpm test` → all pass.

- [ ] **Step 6: Commit** `feat(api): live notes and meeting type run in every meeting; people can change the type`.

---

### Task 8: Notes and type on the dashboard

**Files:**
- Create: `apps/web/src/panels/NotesPanel.tsx`, `apps/web/test/NotesPanel.test.tsx`, `apps/web/src/components/TypeChip.tsx`, `apps/web/test/TypeChip.test.tsx`
- Modify: `apps/web/src/App.tsx`, `apps/web/src/components/MeetingHeader.tsx`, `apps/web/src/api.ts` (+ `apps/web/test/api.test.ts`)

**Interfaces:**
- Consumes: the store's `notes` and `meetingType` (Task 4), and `PATCH /api/meetings/:id/type` (Task 7).
- Produces: `setMeetingType(apiUrl: string, meetingId: string, type: PlaybookId): Promise<void>` in `api.ts`.

- [ ] **Step 1: Failing tests.**

`apps/web/test/NotesPanel.test.tsx`:

```tsx
import { describe, it, expect, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { NotesPanel } from '../src/panels/NotesPanel.js';
import { useMeetingStore, emptyState } from '../src/store/meetingStore.js';

beforeEach(() => useMeetingStore.setState(emptyState()));

describe('NotesPanel', () => {
  it('shows the playbook’s sections with their bullets and owners', () => {
    useMeetingStore.setState({
      meetingType: { type: 'planning', source: 'ai', confidence: 0.9, reason: null },
      notes: {
        version: 2,
        sections: {
          decisions: [{ text: 'Use Postgres', segmentIds: ['s1'] }],
          action_items: [{ text: 'Write the migration', segmentIds: ['s2'], owner: 'Priya' }],
          open_questions: [],
          discussion: [],
        },
      },
    });
    render(<NotesPanel />);
    expect(screen.getByText('Decisions')).toBeInTheDocument();
    expect(screen.getByText('Use Postgres')).toBeInTheDocument();
    expect(screen.getByText('Write the migration')).toBeInTheDocument();
    expect(screen.getByText('Priya')).toBeInTheDocument();
  });

  it('says what it is waiting for before the first update', () => {
    render(<NotesPanel />);
    expect(screen.getByText(/notes appear here as the meeting talks/i)).toBeInTheDocument();
  });
});
```

`apps/web/test/TypeChip.test.tsx`:

```tsx
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { TypeChip } from '../src/components/TypeChip.js';

describe('TypeChip', () => {
  it('shows the guess, who made it and how sure', () => {
    render(<TypeChip value={{ type: 'standup', source: 'ai', confidence: 0.87, reason: 'Round of updates.' }} onChange={() => {}} />);
    expect(screen.getByRole('combobox', { name: /meeting type/i })).toHaveValue('standup');
    expect(screen.getByText('AI · 87%')).toBeInTheDocument();
    expect(screen.getByTitle('Round of updates.')).toBeInTheDocument();
  });

  it('says "set by you" after a person chose', () => {
    render(<TypeChip value={{ type: 'planning', source: 'user', confidence: null, reason: null }} onChange={() => {}} />);
    expect(screen.getByText('set by you')).toBeInTheDocument();
  });

  it('reports a change', () => {
    const onChange = vi.fn();
    render(<TypeChip value={{ type: 'brainstorm', source: 'ai', confidence: 0.5, reason: null }} onChange={onChange} />);
    fireEvent.change(screen.getByRole('combobox', { name: /meeting type/i }), { target: { value: 'incident' } });
    expect(onChange).toHaveBeenCalledWith('incident');
  });
});
```

In `apps/web/test/api.test.ts`, add a test following that file's existing `closeMeeting` test pattern (`vi.spyOn(globalThis, 'fetch')`). `setMeetingType('http://api.test', 'i-1', 'planning')` should call `'http://api.test/api/meetings/i-1/type'` with `method: 'PATCH'`, the JSON body `{"type":"planning"}`, and a JSON content-type header.

Run → FAIL.

- [ ] **Step 2: Implement.**

`apps/web/src/components/TypeChip.tsx`:

```tsx
import { PLAYBOOKS, PLAYBOOK_IDS, type PlaybookId } from '@clausetrace/playbooks';

export interface TypeChipValue {
  type: PlaybookId;
  source: 'ai' | 'user';
  confidence: number | null;
  reason: string | null;
}

/** The guess is shown as a guess: who made it and how sure, with the reason on hover. */
export function TypeChip({ value, onChange }: { value: TypeChipValue; onChange: (type: PlaybookId) => void }) {
  const origin =
    value.source === 'user'
      ? 'set by you'
      : `AI · ${Math.round((value.confidence ?? 0) * 100)}%`;
  return (
    <span className="inline-flex items-center gap-2" title={value.reason ?? undefined}>
      <select
        aria-label="Meeting type"
        value={value.type}
        onChange={(e) => onChange(e.target.value as PlaybookId)}
        className="rounded border border-edge bg-ink px-2 py-1 text-xs font-semibold text-fg-bright"
      >
        {PLAYBOOK_IDS.map((id) => (
          <option key={id} value={id}>
            {PLAYBOOKS[id].label}
          </option>
        ))}
      </select>
      <span className="text-[11px] text-fg-muted">{origin}</span>
    </span>
  );
}
```

`apps/web/src/panels/NotesPanel.tsx`:

```tsx
import { PLAYBOOKS } from '@clausetrace/playbooks';
import { PanelShell } from '../components/PanelShell.js';
import { useMeetingStore } from '../store/meetingStore.js';

export function NotesPanel() {
  const notes = useMeetingStore((s) => s.notes);
  const type = useMeetingStore((s) => s.meetingType?.type ?? 'brainstorm');
  const sections = PLAYBOOKS[type].sections;

  return (
    <PanelShell
      title="Live notes"
      subtitle={`${PLAYBOOKS[type].label} · every line is cited`}
      status={notes === null ? 'empty' : 'ready'}
      emptyMessage="Notes appear here as the meeting talks — decisions, action items and the rest, each tied to what was said."
    >
      <div className="flex flex-col gap-4">
        {sections.map((section) => {
          const bullets = notes?.sections[section.key] ?? [];
          if (bullets.length === 0) return null;
          return (
            <section key={section.key}>
              <h3 className="mb-1.5 text-[11px] font-semibold uppercase tracking-wide text-fg-muted">
                {section.title}
              </h3>
              <ul className="flex flex-col gap-1.5">
                {bullets.map((b) => (
                  <li key={b.text} className="text-[14px] leading-snug text-fg-body" data-segment-ids={b.segmentIds.join(' ')}>
                    {b.text}
                    {b.owner ? <span className="ml-2 rounded bg-ink-header px-1.5 py-0.5 text-[11px] text-fg-bright">{b.owner}</span> : null}
                  </li>
                ))}
              </ul>
            </section>
          );
        })}
      </div>
    </PanelShell>
  );
}
```

Before writing the panel, run `grep -n "status\|subtitle\|emptyMessage\|children" apps/web/src/components/PanelShell.tsx` to confirm `PanelShell`'s props. If `status` takes different literals, or `subtitle` is named differently, adapt the two props to match. `MatchesPanel.tsx` shows a working use.

`apps/web/src/api.ts`, following `closeMeeting`'s pattern:

```ts
export async function setMeetingType(apiUrl: string, meetingId: string, type: PlaybookId): Promise<void> {
  const res = await fetch(`${apiUrl}/api/meetings/${meetingId}/type`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ type }),
  });
  await expectOk(res, 'set meeting type');
}
```

`MeetingHeader.tsx`: read `const meetingType = useMeetingStore((s) => s.meetingType);`. Then, next to the title `Field`, render:

```tsx
        {meetingType !== null && (
          <Field label="Type">
            <TypeChip value={meetingType} onChange={(t) => void setMeetingType(apiUrl, meetingId, t)} />
          </Field>
        )}
```

Also wrap the lifecycle `Field` so it renders only when `meetingType === null || meetingType.type === 'incident'`. The stepper is the incident playbook's.

`App.tsx`: the third column becomes notes plus entities:

```tsx
      <main className="grid min-h-0 flex-1 grid-cols-1 gap-3 overflow-y-auto px-5 pb-4 pt-3 xl:grid-cols-[1.25fr_1fr_1fr] xl:overflow-hidden">
        <div className="min-h-[24rem] xl:min-h-0">
          <MatchesPanel />
        </div>
        <div className="min-h-[24rem] xl:min-h-0">
          <TranscriptPanel />
        </div>
        <div className="flex min-h-[28rem] flex-col gap-3 xl:min-h-0">
          <div className="min-h-0 flex-1">
            <NotesPanel />
          </div>
          <div className="h-56 flex-none">
            <EntitiesPanel />
          </div>
        </div>
      </main>
```

Update the comment above `<main>` to describe the new hierarchy: memory, then what is being said, then what it amounts to.

- [ ] **Step 3: Verify.** `pnpm -r build && pnpm -r typecheck && pnpm test` → all pass. Then run the e2e suite as CI does (API and web started in the background, fresh database) → 6 passed.

- [ ] **Step 4: Commit** `feat(web): live notes and the meeting type on the dashboard`.

---

## Manual check (needs a Groq key)

With `GROQ_API_KEY` set, run `pnpm demo`. Within about 30 s of the replay, the notes panel fills, and every bullet carries `data-segment-ids` that exist in the transcript. The replayed demo script is 12 s long, so the classifier's 60 s threshold is not reached. Lengthening the demo script is step 6's job, and a live Discord call exercises the classifier.
