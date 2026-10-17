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
    const p = new OpenAiCompatibleProvider({
      name: 'groq',
      baseUrl: 'http://x/v1',
      model: 'm',
      apiKey: 'k',
      fetchImpl,
    });

    const text = await p.complete({ ...req, json: true, maxTokens: 50 }, AbortSignal.timeout(1000));

    expect(text).toBe('{"ok":1}');
    expect(body).toMatchObject({
      model: 'm',
      temperature: 0,
      max_tokens: 50,
      response_format: { type: 'json_object' },
    });
    expect(auth).toBe('Bearer k');
  });

  it('gives a reasoning model headroom on top of the answer budget, at low effort', async () => {
    let body: Record<string, unknown> = {};
    const fetchImpl = (async (_url: string | URL, init?: RequestInit) => {
      body = JSON.parse(String(init?.body));
      return new Response(JSON.stringify({ choices: [{ message: { content: '{}' } }] }));
    }) as typeof fetch;
    const p = new OpenAiCompatibleProvider({
      name: 'groq',
      baseUrl: 'http://x/v1',
      model: 'openai/gpt-oss-120b',
      reasoning: { effort: 'low', headroomTokens: 1500 },
      fetchImpl,
    });

    await p.complete({ ...req, json: true, maxTokens: 400 }, AbortSignal.timeout(1000));

    expect(body).toMatchObject({ max_tokens: 1900, reasoning_effort: 'low' });
  });

  it('names the provider error code in the message, so a log says why', async () => {
    const fetchImpl = (async () =>
      new Response(
        JSON.stringify({ error: { code: 'json_validate_failed', message: 'Failed to generate JSON' } }),
        { status: 400 },
      )) as typeof fetch;
    const p = new OpenAiCompatibleProvider({ name: 'groq', baseUrl: 'http://x/v1', model: 'm', fetchImpl });

    await expect(p.complete(req, AbortSignal.timeout(1000))).rejects.toThrow(
      'groq 400 json_validate_failed',
    );
  });

  it('turns an error status into a ProviderError carrying retry-after', async () => {
    const fetchImpl = (async () =>
      new Response('slow down', { status: 429, headers: { 'retry-after': '1' } })) as typeof fetch;
    const p = new OpenAiCompatibleProvider({
      name: 'groq',
      baseUrl: 'http://x/v1',
      model: 'm',
      fetchImpl,
    });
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
    const res = await createRouter({ providers: [a, b], sleep: async () => undefined }).complete(
      req,
    );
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
    const res = await createRouter({
      providers: [hang, provider('b', ['ok'])],
      timeoutMs: 20,
    }).complete(req);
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
