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
      throw new ProviderError(
        `${this.name} ${res.status}`,
        res.status,
        retryAfterMs(res.headers.get('retry-after')),
      );
    }
    return ChatCompletionSchema.parse(await res.json()).choices[0]!.message.content;
  }
}

function retryAfterMs(header: string | null): number | null {
  if (header === null) return null;
  const seconds = Number(header);
  return Number.isFinite(seconds) ? seconds * 1000 : null;
}
