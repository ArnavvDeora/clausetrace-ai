import { describe, it, expect, afterEach } from 'vitest';
import { GroqStructurer, RateLimitError, ConfigurationError } from '../src/index.js';
import { startGroqServer } from './fakes/groq-server.js';

let close: (() => Promise<void>) | undefined;

afterEach(async () => {
  await close?.();
  close = undefined;
});

const article = {
  title: 'Checkout outage',
  text: 'Checkout returned 503 for eleven minutes after a deploy halved the pool size.',
};

const good = JSON.stringify({
  title: 'Checkout outage from pool exhaustion',
  symptoms: 'Checkout returned 503 for eleven minutes.',
  rootCause: 'A deploy halved the connection pool while traffic was at peak.',
  resolution: 'Rolled back the deploy and raised the pool ceiling.',
  affectedServices: ['checkout-api', 'payment-svc'],
});

describe('GroqStructurer', () => {
  it('returns the parsed structured fields', async () => {
    const server = await startGroqServer(() => ({ content: good }));
    close = server.close;

    const fields = await new GroqStructurer({ apiKey: 'k', baseUrl: server.baseUrl }).structure(
      article,
    );

    expect(fields.symptoms).toBe('Checkout returned 503 for eleven minutes.');
    expect(fields.affectedServices).toEqual(['checkout-api', 'payment-svc']);
  });

  it('sends the credential, the model and the article text', async () => {
    const server = await startGroqServer(() => ({ content: good }));
    close = server.close;

    await new GroqStructurer({
      apiKey: 'secret-key',
      model: 'test-model',
      baseUrl: server.baseUrl,
    }).structure(article);

    expect(server.requests[0].authorization).toBe('Bearer secret-key');
    expect(server.requests[0].model).toBe('test-model');
    expect(server.requests[0].userMessage).toContain('halved the pool size');
  });

  it('asks for a JSON object so the reply is parseable', async () => {
    const server = await startGroqServer(() => ({ content: good }));
    close = server.close;

    await new GroqStructurer({ apiKey: 'k', baseUrl: server.baseUrl }).structure(article);

    expect(server.requests[0].responseFormat).toBe('json_object');
  });

  it('truncates a very long article rather than being rejected for length', async () => {
    const server = await startGroqServer(() => ({ content: good }));
    close = server.close;

    await new GroqStructurer({ apiKey: 'k', baseUrl: server.baseUrl }).structure({
      title: 'Long',
      text: 'x'.repeat(50000),
    });

    expect(server.requests[0].userMessage.length).toBeLessThan(20000);
  });

  it('throws when the model returns fields that do not validate', async () => {
    const server = await startGroqServer(() => ({ content: '{"title":"only a title"}' }));
    close = server.close;

    await expect(
      new GroqStructurer({ apiKey: 'k', baseUrl: server.baseUrl }).structure(article),
    ).rejects.toThrow(/structured/i);
  });

  it('throws when the model returns text that is not JSON', async () => {
    const server = await startGroqServer(() => ({ content: 'I cannot help with that.' }));
    close = server.close;

    await expect(
      new GroqStructurer({ apiKey: 'k', baseUrl: server.baseUrl }).structure(article),
    ).rejects.toThrow(/json/i);
  });

  it('throws on a rate limit so the miner can record the failure', async () => {
    const server = await startGroqServer(() => ({ status: 429 }));
    close = server.close;

    await expect(
      new GroqStructurer({ apiKey: 'k', baseUrl: server.baseUrl }).structure(article),
    ).rejects.toThrow(/429/);
  });
});

describe('free-tier behaviour', () => {
  it('truncates to the configured budget rather than a fixed 16k', async () => {
    const server = await startGroqServer(() => ({ content: good }));
    close = server.close;

    await new GroqStructurer({
      apiKey: 'k',
      baseUrl: server.baseUrl,
      maxArticleChars: 2000,
    }).structure({ title: 'Long', text: 'x'.repeat(50000) });

    // The prompt carries the title and a newline as well, so compare generously.
    expect(server.requests[0].userMessage.length).toBeLessThan(2200);
  });

  it('raises a rate-limit error the miner can recognise, not a generic failure', async () => {
    const server = await startGroqServer(() => ({ status: 429 }));
    close = server.close;

    await expect(
      new GroqStructurer({ apiKey: 'k', baseUrl: server.baseUrl }).structure(article),
    ).rejects.toBeInstanceOf(RateLimitError);
  });

  it('treats a daily-quota rejection as a rate limit too', async () => {
    const server = await startGroqServer(() => ({ status: 413 }));
    close = server.close;

    await expect(
      new GroqStructurer({ apiKey: 'k', baseUrl: server.baseUrl }).structure(article),
    ).rejects.toBeInstanceOf(RateLimitError);
  });

  it('does not raise a rate-limit error for an ordinary failure', async () => {
    const server = await startGroqServer(() => ({ status: 500 }));
    close = server.close;

    await expect(
      new GroqStructurer({ apiKey: 'k', baseUrl: server.baseUrl }).structure(article),
    ).rejects.not.toBeInstanceOf(RateLimitError);
  });
});

describe('configuration failures', () => {
  it('raises a configuration error for an unknown model', async () => {
    // Groq answers 404 when the model id has been retired, which happens without
    // warning. Every url in the run would hit it, so it is not a per-url failure.
    const server = await startGroqServer(() => ({ status: 404 }));
    close = server.close;

    await expect(
      new GroqStructurer({ apiKey: 'k', baseUrl: server.baseUrl }).structure(article),
    ).rejects.toBeInstanceOf(ConfigurationError);
  });

  it('raises a configuration error for a rejected key', async () => {
    const server = await startGroqServer(() => ({ status: 401 }));
    close = server.close;

    await expect(
      new GroqStructurer({ apiKey: 'k', baseUrl: server.baseUrl }).structure(article),
    ).rejects.toBeInstanceOf(ConfigurationError);
  });

  it('leaves a server error as an ordinary per-url failure', async () => {
    const server = await startGroqServer(() => ({ status: 500 }));
    close = server.close;

    await expect(
      new GroqStructurer({ apiKey: 'k', baseUrl: server.baseUrl }).structure(article),
    ).rejects.not.toBeInstanceOf(ConfigurationError);
  });
});
