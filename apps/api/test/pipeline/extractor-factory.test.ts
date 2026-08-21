import { describe, it, expect } from 'vitest';
import { chooseExtractor, extractorEndpoint } from '../../src/pipeline/extractor-factory.js';

const noop = (): void => undefined;

describe('chooseExtractor', () => {
  it('defaults to regex, which is what the free tier can afford', () => {
    expect(chooseExtractor({}, noop).name).toBe('regex');
  });

  it('uses the hosted provider when it is asked for and has a key', () => {
    expect(chooseExtractor({ NER_PROVIDER: 'groq', GROQ_API_KEY: 'k' }, noop).name).toBe('groq');
  });

  it('falls back to regex when the hosted provider is asked for without a key', () => {
    // Starting with a broken extractor and finding out per segment is worse than
    // starting with the one that works.
    expect(chooseExtractor({ NER_PROVIDER: 'groq' }, noop).name).toBe('regex');
  });

  it('uses the local model when the provider is ollama, with no key', () => {
    expect(chooseExtractor({ NER_PROVIDER: 'ollama' }, noop).name).toBe('ollama');
  });

  it('prefers ollama over a hosted key that happens to be present', () => {
    // The flag is an egress decision. A key left in the environment must not send
    // the transcript somewhere the operator has said it must not go.
    expect(chooseExtractor({ NER_PROVIDER: 'ollama', GROQ_API_KEY: 'k' }, noop).name).toBe(
      'ollama',
    );
  });
});

describe('extractorEndpoint — the egress claim, as a test', () => {
  it('is nothing at all for regex, which makes no calls', () => {
    expect(extractorEndpoint({})).toBeNull();
  });

  it('is loopback for the local provider', () => {
    // §6 claims that with the local providers set, no incident content leaves the
    // deployment. That is a claim about where bytes go, so it is checkable.
    expect(extractorEndpoint({ NER_PROVIDER: 'ollama' })).toMatch(
      /^http:\/\/(127\.0\.0\.1|localhost):/,
    );
  });

  it('names the hosted endpoint when the hosted provider is configured', () => {
    // The other half of the same claim: when it is not a local build, this says so
    // plainly rather than leaving the operator to infer it.
    expect(extractorEndpoint({ NER_PROVIDER: 'groq', GROQ_API_KEY: 'k' })).toContain(
      'api.groq.com',
    );
  });

  it('reports no endpoint when the hosted provider was asked for without a key', () => {
    expect(extractorEndpoint({ NER_PROVIDER: 'groq' })).toBeNull();
  });
});
