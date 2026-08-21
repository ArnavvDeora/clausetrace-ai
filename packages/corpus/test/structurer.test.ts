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

describe('timeline tolerance', () => {
  const withTimeline = (timeline) =>
    JSON.stringify({
      title: 'Checkout outage',
      symptoms: 'Checkout returned 503.',
      rootCause: 'A deploy halved the pool.',
      resolution: 'Rolled back.',
      timeline,
    });

  it('accepts the documented ts/text shape', async () => {
    const server = await startGroqServer(() => ({
      content: withTimeline([{ ts: '14:02', text: 'alert fired' }]),
    }));
    close = server.close;

    const fields = await new GroqStructurer({ apiKey: 'k', baseUrl: server.baseUrl }).structure(article);

    expect(fields.timeline).toEqual([{ ts: '14:02', text: 'alert fired' }]);
  });

  it('normalises the time/event shape models actually emit', async () => {
    const server = await startGroqServer(() => ({
      content: withTimeline([{ time: '14:02', event: 'alert fired' }]),
    }));
    close = server.close;

    const fields = await new GroqStructurer({ apiKey: 'k', baseUrl: server.baseUrl }).structure(article);

    expect(fields.timeline).toEqual([{ ts: '14:02', text: 'alert fired' }]);
  });

  it('normalises timestamp/description too', async () => {
    const server = await startGroqServer(() => ({
      content: withTimeline([{ timestamp: '2024-03-11T09:00:00Z', description: 'pool exhausted' }]),
    }));
    close = server.close;

    const fields = await new GroqStructurer({ apiKey: 'k', baseUrl: server.baseUrl }).structure(article);

    expect(fields.timeline).toEqual([{ ts: '2024-03-11T09:00:00Z', text: 'pool exhausted' }]);
  });

  it('keeps the document when the timeline is a plain list of strings', async () => {
    const server = await startGroqServer(() => ({
      content: withTimeline(['14:02 alert fired', '14:09 pool raised']),
    }));
    close = server.close;

    const fields = await new GroqStructurer({ apiKey: 'k', baseUrl: server.baseUrl }).structure(article);

    expect(fields.resolution).toBe('Rolled back.');
    expect(fields.timeline).toEqual([
      { ts: '', text: '14:02 alert fired' },
      { ts: '', text: '14:09 pool raised' },
    ]);
  });

  it('drops an unsalvageable timeline rather than the whole post-mortem', async () => {
    // The timeline is optional context. Losing a real incident because its optional
    // field arrived in an unexpected shape is the wrong trade.
    const server = await startGroqServer(() => ({ content: withTimeline({ nope: true }) }));
    close = server.close;

    const fields = await new GroqStructurer({ apiKey: 'k', baseUrl: server.baseUrl }).structure(article);

    expect(fields.timeline).toBeUndefined();
    expect(fields.symptoms).toBe('Checkout returned 503.');
  });

  it('still rejects a document missing a required field', async () => {
    const server = await startGroqServer(() => ({ content: '{"title":"only a title"}' }));
    close = server.close;

    await expect(
      new GroqStructurer({ apiKey: 'k', baseUrl: server.baseUrl }).structure(article),
    ).rejects.toThrow(/structured/i);
  });
});

describe('prose field tolerance', () => {
  const body = (over) =>
    JSON.stringify({
      title: 'Checkout outage',
      symptoms: 'Checkout returned 503.',
      rootCause: 'A deploy halved the pool.',
      resolution: 'Rolled back.',
      ...over,
    });

  it('joins a bulleted symptoms list into prose', async () => {
    // The model sometimes answers in bullets. The field is prose to every consumer —
    // it is embedded and lexically indexed — so join rather than reject.
    const server = await startGroqServer(() => ({
      content: body({ symptoms: ['Checkout returned 503.', 'Latency passed 30s.'] }),
    }));
    close = server.close;

    const fields = await new GroqStructurer({ apiKey: 'k', baseUrl: server.baseUrl }).structure(article);

    expect(fields.symptoms).toBe('Checkout returned 503. Latency passed 30s.');
  });

  it('joins a bulleted resolution too', async () => {
    const server = await startGroqServer(() => ({
      content: body({ resolution: ['Rolled the deploy back.', 'Raised the ceiling.'] }),
    }));
    close = server.close;

    const fields = await new GroqStructurer({ apiKey: 'k', baseUrl: server.baseUrl }).structure(article);

    expect(fields.resolution).toBe('Rolled the deploy back. Raised the ceiling.');
  });

  it('drops non-string entries rather than stringifying objects', async () => {
    const server = await startGroqServer(() => ({
      content: body({ rootCause: ['A deploy halved the pool.', { nested: 'noise' }] }),
    }));
    close = server.close;

    const fields = await new GroqStructurer({ apiKey: 'k', baseUrl: server.baseUrl }).structure(article);

    expect(fields.rootCause).toBe('A deploy halved the pool.');
  });

  it('still rejects a field that is genuinely absent', async () => {
    const server = await startGroqServer(() => ({ content: body({ symptoms: undefined }) }));
    close = server.close;

    await expect(
      new GroqStructurer({ apiKey: 'k', baseUrl: server.baseUrl }).structure(article),
    ).rejects.toThrow(/structured/i);
  });

  it('still rejects an empty array, which carries no information', async () => {
    const server = await startGroqServer(() => ({ content: body({ symptoms: [] }) }));
    close = server.close;

    await expect(
      new GroqStructurer({ apiKey: 'k', baseUrl: server.baseUrl }).structure(article),
    ).rejects.toThrow(/structured/i);
  });
});
