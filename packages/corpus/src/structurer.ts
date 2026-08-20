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

/** Groq's context is finite and post-mortems can be very long; the incident detail is at the top. */
const MAX_ARTICLE_CHARS = 16000;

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
}

export class GroqStructurer implements StructurerPort {
  private readonly apiKey: string;
  private readonly model: string;
  private readonly baseUrl: string;
  private readonly fetchImpl: typeof fetch;

  constructor(opts: GroqStructurerOptions) {
    this.apiKey = opts.apiKey;
    // Groq retires model ids faster than this repository changes; keep it in config.
    this.model = opts.model ?? process.env.GROQ_MODEL ?? 'llama-3.3-70b-versatile';
    this.baseUrl = opts.baseUrl ?? 'https://api.groq.com/openai/v1';
    this.fetchImpl = opts.fetchImpl ?? fetch;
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
            content: `Title: ${article.title}\n\n${article.text.slice(0, MAX_ARTICLE_CHARS)}`,
          },
        ],
      }),
    });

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
