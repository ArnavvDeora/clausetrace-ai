import {
  OpenAiCompatibleProvider,
  createRouter,
  type Llm,
  type LlmProvider,
} from '@clausetrace/llm';

/**
 * A reasoning model spends hidden tokens before it answers, billed against the same
 * max_tokens; without headroom a summary's 400-token budget runs out mid-thought and
 * the provider rejects the half-written JSON (Groq: json_validate_failed).
 */
export function reasoningFor(
  model: string,
): { effort: 'low'; headroomTokens: number } | undefined {
  return /gpt-oss|(^|\/)o\d/i.test(model) ? { effort: 'low', headroomTokens: 1500 } : undefined;
}

/** Every provider is built here, so none can miss the reasoning headroom. */
function provider(opts: { name: string; baseUrl: string; model: string; apiKey?: string }) {
  const reasoning = reasoningFor(opts.model);
  return new OpenAiCompatibleProvider({ ...opts, ...(reasoning ? { reasoning } : {}) });
}

function providers(env: NodeJS.ProcessEnv): LlmProvider[] {
  // An egress decision, checked before any key: a Groq key left in the environment
  // must not quietly send the transcript somewhere the operator said it must not go.
  if (env.LLM_PROVIDER === 'ollama') {
    return [
      provider({
        name: 'ollama',
        baseUrl: env.OLLAMA_BASE_URL || 'http://127.0.0.1:11434/v1',
        model: env.OLLAMA_MODEL ?? 'llama3.1:8b',
      }),
    ];
  }

  const list: LlmProvider[] = [];
  if (env.GROQ_API_KEY) {
    list.push(
      provider({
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
      provider({
        name: env.LLM_FALLBACK_NAME ?? 'fallback',
        baseUrl: env.LLM_FALLBACK_BASE_URL,
        model: env.LLM_FALLBACK_MODEL,
        ...(env.LLM_FALLBACK_API_KEY ? { apiKey: env.LLM_FALLBACK_API_KEY } : {}),
      }),
    );
  }
  if (env.OLLAMA_BASE_URL) {
    list.push(
      provider({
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
  return list.length === 0
    ? null
    : createRouter({ providers: list, ...(onFailure ? { onFailure } : {}) });
}
