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
    expect(
      llmProviderNames({ GROQ_API_KEY: 'g', LLM_FALLBACK_BASE_URL: 'https://x' }),
    ).toEqual(['groq']);
  });
});
