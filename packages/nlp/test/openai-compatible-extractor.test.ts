import { describe, it, expect, afterEach } from 'vitest';
import { OpenAiCompatibleEntityExtractor } from '../src/index.js';
import { startGroqServer } from './fakes/groq-server.js';

let close: (() => Promise<void>) | undefined;

afterEach(async () => {
  await close?.();
  close = undefined;
});

const segments = [{ segmentId: 's-1', text: 'payment-svc returned ERR_5011 after the deploy' }];

const answer = (entities: unknown): string => JSON.stringify({ entities });

describe('OpenAiCompatibleEntityExtractor', () => {
  it('returns the entities the model reports', async () => {
    const server = await startGroqServer(() => ({
      content: answer([{ type: 'ERROR_CODE', value: 'ERR_5011', confidence: 0.92 }]),
    }));
    close = server.close;

    const found = await new OpenAiCompatibleEntityExtractor({
      apiKey: 'k',
      baseUrl: server.baseUrl,
    }).extract(segments);

    expect(found).toHaveLength(1);
    expect(found[0]?.canonicalValue).toBe('ERR_5011');
    expect(found[0]?.confidence).toBeCloseTo(0.92);
  });

  it('locates the mention itself rather than trusting the model for offsets', async () => {
    // A model asked for character offsets will confidently return wrong ones, and a
    // wrong offset highlights the wrong words. The value is searchable; the offset is
    // ours to compute.
    const server = await startGroqServer(() => ({
      content: answer([{ type: 'ERROR_CODE', value: 'ERR_5011', confidence: 0.9 }]),
    }));
    close = server.close;

    const [entity] = await new OpenAiCompatibleEntityExtractor({
      apiKey: 'k',
      baseUrl: server.baseUrl,
    }).extract(segments);

    expect(entity?.mentions).toEqual([{ segmentId: 's-1', charStart: 21, charEnd: 29 }]);
  });

  it('canonicalises the value so it matches the corpus', async () => {
    const server = await startGroqServer(() => ({
      content: answer([{ type: 'SERVICE_NAME', value: 'Payment-SVC', confidence: 0.8 }]),
    }));
    close = server.close;

    const [entity] = await new OpenAiCompatibleEntityExtractor({
      apiKey: 'k',
      baseUrl: server.baseUrl,
    }).extract([{ segmentId: 's-1', text: 'Payment-SVC is down' }]);

    expect(entity?.canonicalValue).toBe('payment-svc');
    expect(entity?.rawValue).toBe('Payment-SVC');
  });

  it('drops an entity whose value does not appear in the text', async () => {
    // Hallucinated entities are worse than missing ones: they drive retrieval and
    // appear in the rail as though someone said them.
    const server = await startGroqServer(() => ({
      content: answer([{ type: 'ERROR_CODE', value: 'ERR_9999', confidence: 0.99 }]),
    }));
    close = server.close;

    const found = await new OpenAiCompatibleEntityExtractor({
      apiKey: 'k',
      baseUrl: server.baseUrl,
    }).extract(segments);

    expect(found).toEqual([]);
  });

  it('drops an entity with a type outside the vocabulary', async () => {
    const server = await startGroqServer(() => ({
      content: answer([{ type: 'VIBE', value: 'payment-svc', confidence: 0.9 }]),
    }));
    close = server.close;

    const found = await new OpenAiCompatibleEntityExtractor({
      apiKey: 'k',
      baseUrl: server.baseUrl,
    }).extract(segments);

    expect(found).toEqual([]);
  });

  it('sends the credential and the segment text', async () => {
    const server = await startGroqServer(() => ({ content: answer([]) }));
    close = server.close;

    await new OpenAiCompatibleEntityExtractor({ apiKey: 'secret', baseUrl: server.baseUrl }).extract(segments);

    expect(server.calls[0]?.authorization).toBe('Bearer secret');
    expect(server.calls[0]?.userMessage).toContain('ERR_5011');
  });

  it('sends no authorization header when no key is configured', async () => {
    // Ollama has no auth. `Bearer undefined` is how you get a confusing 401 from a
    // server that was never going to check.
    const server = await startGroqServer(() => ({ content: answer([]) }));
    close = server.close;

    await new OpenAiCompatibleEntityExtractor({ baseUrl: server.baseUrl }).extract(segments);

    expect(server.calls[0]?.authorization).toBe('');
  });

  it('is named for its provider, so a fallback log says which one failed', () => {
    expect(new OpenAiCompatibleEntityExtractor({ apiKey: 'k', name: 'ollama' }).name).toBe(
      'ollama',
    );
  });

  it('is not degraded, because it is the intended extractor', () => {
    expect(new OpenAiCompatibleEntityExtractor({ apiKey: 'k' }).degraded).toBe(false);
    expect(new OpenAiCompatibleEntityExtractor({ apiKey: 'k' }).name).toBe('llm');
  });

  it('reports a provider failure rather than returning nothing', async () => {
    // An empty list is indistinguishable from a segment that genuinely contained no
    // entities, so swallowing the failure meant an outage looked like quiet. The
    // never-interrupt-the-call policy lives in withFallback, which catches this and
    // extracts the batch with regex instead.
    const server = await startGroqServer(() => ({ status: 500 }));
    close = server.close;

    await expect(
      new OpenAiCompatibleEntityExtractor({ apiKey: 'k', baseUrl: server.baseUrl }).extract(segments),
    ).rejects.toThrow(/500/);
  });

  it('reports an answer that is prose rather than json', async () => {
    const server = await startGroqServer(() => ({ content: 'I think it is the pool' }));
    close = server.close;

    await expect(
      new OpenAiCompatibleEntityExtractor({ apiKey: 'k', baseUrl: server.baseUrl }).extract(segments),
    ).rejects.toThrow();
  });

  it('makes one call for a batch of segments', async () => {
    const server = await startGroqServer(() => ({ content: answer([]) }));
    close = server.close;

    await new OpenAiCompatibleEntityExtractor({ apiKey: 'k', baseUrl: server.baseUrl }).extract([
      { segmentId: 's-1', text: 'first line' },
      { segmentId: 's-2', text: 'second line' },
    ]);

    expect(server.calls).toHaveLength(1);
  });
});
