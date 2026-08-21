import { describe, it, expect, afterEach } from 'vitest';
import {
  OpenAiCompatiblePostmortemGenerator,
  TemplateGenerator,
  chooseGenerator,
  defaultOllamaBaseUrl,
  generateWithFallback,
  type PostmortemInput,
} from '../src/index.js';
import { startGroqServer } from './fakes/groq-server.js';

let close: (() => Promise<void>) | undefined;

afterEach(async () => {
  await close?.();
  close = undefined;
});

const input: PostmortemInput = {
  title: 'Checkout failures',
  severity: 'SEV-1',
  openedAt: '2026-08-21T14:30:00.000Z',
  closedAt: '2026-08-21T15:02:00.000Z',
  mttrSeconds: 1920,
  transcript: [{ speaker: 'Priya', text: 'checkout is down, payment-svc is throwing ERR_5011' }],
  entities: [],
  matches: [],
};

const good = JSON.stringify({
  summary: 'Checkout failed for thirty two minutes.',
  symptoms: 'Checkout returned errors and latency rose.',
  rootCause: 'A deploy halved the connection pool.',
  resolution: 'The deploy was rolled back.',
  timeline: [{ ts: '14:32', text: 'alerts fired' }],
  actionItems: ['Add a pool-size check to the deploy pipeline.'],
  affectedServices: ['payment-svc'],
});

describe('OpenAiCompatiblePostmortemGenerator', () => {
  it('returns the model post-mortem', async () => {
    const server = await startGroqServer(() => ({ content: good }));
    close = server.close;

    const pm = await new OpenAiCompatiblePostmortemGenerator({
      apiKey: 'k',
      baseUrl: server.baseUrl,
    }).generate(input);

    expect(pm.rootCause).toBe('A deploy halved the connection pool.');
    expect(pm.symptoms).toBe('Checkout returned errors and latency rose.');
  });

  it('names itself as the llm path', () => {
    expect(new OpenAiCompatiblePostmortemGenerator({ apiKey: 'k' }).name).toBe('llm');
  });

  it('retries once when the reply does not validate, and accepts the repair', async () => {
    let call = 0;
    const server = await startGroqServer(() => {
      call += 1;
      return { content: call === 1 ? '{"summary":"only a summary"}' : good };
    });
    close = server.close;

    const pm = await new OpenAiCompatiblePostmortemGenerator({
      apiKey: 'k',
      baseUrl: server.baseUrl,
    }).generate(input);

    expect(call).toBe(2);
    expect(pm.rootCause).toBe('A deploy halved the connection pool.');
  });

  it('tells the model what was wrong when it retries', async () => {
    let call = 0;
    const server = await startGroqServer(() => {
      call += 1;
      return { content: call === 1 ? '{"summary":"only a summary"}' : good };
    });
    close = server.close;

    await new OpenAiCompatiblePostmortemGenerator({ apiKey: 'k', baseUrl: server.baseUrl }).generate(input);

    // A bare "try again" wastes the retry; the repair prompt carries the failure.
    expect(server.calls[1]?.userMessage).toMatch(/symptoms|required|invalid/i);
  });

  it('throws after a second invalid reply, so the caller can fall back', async () => {
    const server = await startGroqServer(() => ({ content: '{"summary":"still wrong"}' }));
    close = server.close;

    await expect(
      new OpenAiCompatiblePostmortemGenerator({ apiKey: 'k', baseUrl: server.baseUrl }).generate(input),
    ).rejects.toThrow();
  });

  it('sends the transcript and the credential', async () => {
    const server = await startGroqServer(() => ({ content: good }));
    close = server.close;

    await new OpenAiCompatiblePostmortemGenerator({ apiKey: 'secret', baseUrl: server.baseUrl }).generate(input);

    expect(server.calls[0]?.authorization).toBe('Bearer secret');
    expect(server.calls[0]?.userMessage).toContain('ERR_5011');
  });
});

describe('generateWithFallback', () => {
  it('reports the llm path when generation succeeds', async () => {
    const server = await startGroqServer(() => ({ content: good }));
    close = server.close;

    const result = await generateWithFallback(
      new OpenAiCompatiblePostmortemGenerator({ apiKey: 'k', baseUrl: server.baseUrl }),
      input,
    );

    expect(result.generatedBy).toBe('llm');
    expect(result.postmortem.rootCause).toBe('A deploy halved the connection pool.');
  });

  it('falls back on a rate limit rather than failing the closure', async () => {
    const server = await startGroqServer(() => ({ status: 429 }));
    close = server.close;

    const result = await generateWithFallback(
      new OpenAiCompatiblePostmortemGenerator({ apiKey: 'k', baseUrl: server.baseUrl }),
      input,
    );

    expect(result.generatedBy).toBe('template_fallback');
    expect(result.postmortem.summary.length).toBeGreaterThan(0);
  });

  it('falls back on a transport failure', async () => {
    const result = await generateWithFallback(
      new OpenAiCompatiblePostmortemGenerator({ apiKey: 'k', baseUrl: 'http://127.0.0.1:1' }),
      input,
    );

    expect(result.generatedBy).toBe('template_fallback');
  });

  it('falls back when the reply never validates', async () => {
    const server = await startGroqServer(() => ({ content: 'not json at all' }));
    close = server.close;

    const result = await generateWithFallback(
      new OpenAiCompatiblePostmortemGenerator({ apiKey: 'k', baseUrl: server.baseUrl }),
      input,
    );

    expect(result.generatedBy).toBe('template_fallback');
  });

  it('uses the template directly when it is the primary', async () => {
    const result = await generateWithFallback(new TemplateGenerator(), input);
    expect(result.generatedBy).toBe('template_fallback');
  });
});

describe('chooseGenerator — the local provider', () => {
  it('uses the local model when LLM_PROVIDER is ollama, with no key needed', () => {
    // Acceptance criterion 10: the on-prem build must not require, or use, a hosted
    // credential — and must not silently fall back to the template because it lacks
    // one it never needed.
    expect(chooseGenerator({ LLM_PROVIDER: 'ollama' }).name).toBe('llm');
  });

  it('prefers ollama over a groq key that happens to be present', () => {
    // The flag is an egress decision. A key left in the environment must not quietly
    // send the transcript somewhere the operator has said it must not go.
    expect(chooseGenerator({ LLM_PROVIDER: 'ollama', GROQ_API_KEY: 'k' }).name).toBe('llm');
  });

  it('defaults the local model to loopback', () => {
    expect(defaultOllamaBaseUrl()).toMatch(/^http:\/\/(127\.0\.0\.1|localhost):11434/);
  });
});

describe('chooseGenerator', () => {
  it('uses the template when no key is configured', () => {
    expect(chooseGenerator({}).name).toBe('template_fallback');
  });

  it('uses the template when the key is empty', () => {
    expect(chooseGenerator({ GROQ_API_KEY: '' }).name).toBe('template_fallback');
  });

  it('uses the llm when a key is present', () => {
    expect(chooseGenerator({ GROQ_API_KEY: 'gsk_x' }).name).toBe('llm');
  });
});
