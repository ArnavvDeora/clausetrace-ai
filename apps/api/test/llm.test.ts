import { describe, it, expect } from 'vitest';
import { chooseLlm, llmProviderNames, reasoningFor } from '../src/llm.js';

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
    expect(
      llmProviderNames({ GROQ_API_KEY: 'g', LLM_FALLBACK_BASE_URL: 'https://x' }),
    ).toEqual(['groq']);
  });
});

describe('local-only mode', () => {
  it('keeps transcript text local when the operator asked for local-only', () => {
    expect(
      llmProviderNames({
        LLM_PROVIDER: 'ollama',
        GROQ_API_KEY: 'g',
        OLLAMA_BASE_URL: 'http://127.0.0.1:11434/v1',
      }),
    ).toEqual(['ollama']);
  });

  it('defaults the local server to loopback in local-only mode', () => {
    expect(llmProviderNames({ LLM_PROVIDER: 'ollama', GROQ_API_KEY: 'g' })).toEqual(['ollama']);
  });
});

describe('reasoning models', () => {
  it('gives gpt-oss and o-series headroom to think before the JSON', () => {
    expect(reasoningFor('openai/gpt-oss-120b')).toEqual({ effort: 'low', headroomTokens: 1500 });
    expect(reasoningFor('gpt-oss:20b')).not.toBeUndefined();
    expect(reasoningFor('o4-mini')).not.toBeUndefined();
  });

  it('leaves an ordinary model alone', () => {
    expect(reasoningFor('llama3.1:8b')).toBeUndefined();
    expect(reasoningFor('meta-llama/llama-3.3-70b-instruct:free')).toBeUndefined();
  });
});
