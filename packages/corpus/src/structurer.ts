import { z } from 'zod';
import type { Article } from './article.js';

export const StructuredFieldsSchema = z.object({
  title: z.string().min(1),
  symptoms: z.string().min(1),
  rootCause: z.string().min(1),
  resolution: z.string().min(1),
  timeline: z.array(z.object({ ts: z.string(), text: z.string() })).optional(),
  affectedServices: z.array(z.string()).optional(),
});

export type StructuredFields = z.infer<typeof StructuredFieldsSchema>;

export interface StructurerPort {
  structure(article: Article): Promise<StructuredFields>;
}

const ChatCompletionSchema = z.object({
  choices: z.array(z.object({ message: z.object({ content: z.string() }) })).min(1),
});

/**
 * Groq's free tier is capped on tokens per day, not requests, so the length of each
 * article is what decides how much of the corpus fits in a day. Post-mortems put
 * impact and cause near the top, so a tighter budget costs less than it sounds like:
 * 6000 characters is roughly 1.5k tokens, or about 60 documents a day on the free
 * tier against 100k. Override with CORPUS_MAX_CHARS when a key is not rate limited.
 */
const DEFAULT_MAX_ARTICLE_CHARS = 6000;

/**
 * Distinguishable so the miner can stop the run rather than burning through every
 * remaining url against a limit that will reject all of them.
 */
export class RateLimitError extends Error {
  constructor(status: number) {
    super(`groq rate limit or quota reached: ${status}`);
    this.name = 'RateLimitError';
  }
}

const SYSTEM_PROMPT = [
  'You convert a published engineering post-mortem into structured fields.',
  'Reply with a JSON object and nothing else, with keys:',
  'title, symptoms, rootCause, resolution, and optionally timeline and affectedServices.',
  'symptoms: what an engineer would have observed while the incident was live.',
  'rootCause: the underlying cause the authors identified.',
  'resolution: what actually fixed it.',
  'Summarise in your own words. Do not copy sentences verbatim from the article.',
].join(' ');

export interface GroqStructurerOptions {
  apiKey: string;
  model?: string;
  baseUrl?: string;
  fetchImpl?: typeof fetch;
  maxArticleChars?: number;
}

export class GroqStructurer implements StructurerPort {
  private readonly apiKey: string;
  private readonly model: string;
  private readonly baseUrl: string;
  private readonly fetchImpl: typeof fetch;
  private readonly maxArticleChars: number;

  constructor(opts: GroqStructurerOptions) {
    this.apiKey = opts.apiKey;
    // Groq retires model ids faster than this repository changes; keep it in config.
    this.model = opts.model ?? process.env.GROQ_MODEL ?? 'llama-3.3-70b-versatile';
    this.baseUrl = opts.baseUrl ?? 'https://api.groq.com/openai/v1';
    this.fetchImpl = opts.fetchImpl ?? fetch;
    this.maxArticleChars =
      opts.maxArticleChars ??
      Number(process.env.CORPUS_MAX_CHARS ?? DEFAULT_MAX_ARTICLE_CHARS);
  }

  async structure(article: Article): Promise<StructuredFields> {
    const res = await this.fetchImpl(`${this.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${this.apiKey}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        model: this.model,
        temperature: 0,
        response_format: { type: 'json_object' },
        messages: [
          { role: 'system', content: SYSTEM_PROMPT },
          {
            role: 'user',
            content: `Title: ${article.title}\n\n${article.text.slice(0, this.maxArticleChars)}`,
          },
        ],
      }),
    });

    // 429 is the per-minute limit; 413 is how an over-budget request is refused.
    if (res.status === 429 || res.status === 413) throw new RateLimitError(res.status);
    if (!res.ok) throw new Error(`groq request failed: ${res.status}`);

    const envelope = ChatCompletionSchema.parse(await res.json());
    const [choice] = envelope.choices;
    // The schema guarantees at least one choice; this keeps the compiler in agreement.
    if (choice === undefined) throw new Error('groq returned no choices');
    const content = choice.message.content;

    let parsed: unknown;
    try {
      parsed = JSON.parse(content);
    } catch {
      throw new Error('groq did not return json');
    }

    const fields = StructuredFieldsSchema.safeParse(parsed);
    if (!fields.success) {
      throw new Error(`groq returned incomplete structured fields: ${fields.error.message}`);
    }
    return fields.data;
  }
}
