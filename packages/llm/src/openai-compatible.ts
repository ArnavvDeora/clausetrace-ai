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
  /**
   * For a reasoning model (gpt-oss, o-series): its hidden reasoning is billed against
   * max_tokens, so a 400-token answer budget is spent thinking and the JSON never
   * arrives. Headroom is added on top of each caller's budget; effort keeps it short.
   */
  reasoning?: { effort: 'low' | 'medium' | 'high'; headroomTokens: number };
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
        max_tokens: (req.maxTokens ?? 1024) + (this.opts.reasoning?.headroomTokens ?? 0),
        ...(this.opts.reasoning ? { reasoning_effort: this.opts.reasoning.effort } : {}),
        ...(req.json ? { response_format: { type: 'json_object' } } : {}),
      }),
    });
    if (!res.ok) {
      const code = await errorCode(res);
      const retry = retryAfterMs(res.headers.get('retry-after'));
      // The wait is in the message too: callers above the router see only messages.
      throw new ProviderError(
        `${this.name} ${res.status}${code ? ` ${code}` : ''}${retry !== null ? ` (retry after ${retry} ms)` : ''}`,
        res.status,
        retry,
      );
    }
    return ChatCompletionSchema.parse(await res.json()).choices[0]!.message.content;
  }
}

/** "json_validate_failed" says far more in a log than a bare 400 does. */
async function errorCode(res: Response): Promise<string | null> {
  try {
    const body = (await res.json()) as { error?: { code?: unknown; type?: unknown } };
    const code = body.error?.code ?? body.error?.type;
    return typeof code === 'string' ? code : null;
  } catch {
    return null;
  }
}

function retryAfterMs(header: string | null): number | null {
  if (header === null) return null;
  const seconds = Number(header);
  return Number.isFinite(seconds) ? seconds * 1000 : null;
}
