import { z } from 'zod';
import type { Article } from './article.js';

const TimelineEntrySchema = z.object({ ts: z.string(), text: z.string() });

/**
 * Models name timeline keys however they like — `time`/`event`, `timestamp`/
 * `description`, or a bare list of strings. The timeline is optional context, so
 * losing a real post-mortem because its optional field arrived in an unexpected
 * shape is the wrong trade: normalise what can be read, drop what cannot.
 */
function normaliseTimeline(raw: unknown): Array<{ ts: string; text: string }> | undefined {
  if (!Array.isArray(raw)) return undefined;

  const entries = raw.flatMap((item): Array<{ ts: string; text: string }> => {
    if (typeof item === 'string') return [{ ts: '', text: item }];
    if (typeof item !== 'object' || item === null) return [];

    const record = item as Record<string, unknown>;
    const ts = record.ts ?? record.time ?? record.timestamp ?? record.at ?? '';
    const text = record.text ?? record.event ?? record.description ?? record.detail;
    if (typeof text !== 'string' || text === '') return [];
    return [{ ts: typeof ts === 'string' ? ts : String(ts), text }];
  });

  return entries.length === 0 ? undefined : entries;
}

/**
 * Models answer prose fields in bullets about a tenth of the time. Every consumer
 * treats these as prose — they are embedded and lexically indexed — so a list is
 * joined rather than rejected. An absent or empty field still fails: that carries no
 * information, and a document without symptoms cannot be retrieved usefully.
 */
function joinProse(raw: unknown): unknown {
  if (!Array.isArray(raw)) return raw;
  const parts = raw.filter((p): p is string => typeof p === 'string' && p.trim() !== '');
  return parts.length === 0 ? undefined : parts.join(' ');
}

const ProseField = z.preprocess(joinProse, z.string().min(1));

export const StructuredFieldsSchema = z.object({
  title: ProseField,
  symptoms: ProseField,
  rootCause: ProseField,
  resolution: ProseField,
  timeline: z.preprocess(normaliseTimeline, z.array(TimelineEntrySchema).optional()),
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

/**
 * A wrong model id or a rejected key fails identically for every url in the run, so
 * it is a stop condition rather than a per-url failure. Groq retires model ids
 * without warning — 404 here means the id in GROQ_MODEL no longer exists.
 */
export class ConfigurationError extends Error {
  constructor(status: number, detail: string) {
    super(`groq rejected the request as misconfigured (${status}): ${detail}`);
    this.name = 'ConfigurationError';
  }
}

const SYSTEM_PROMPT = [
  'You convert a published engineering post-mortem into structured fields.',
  'Reply with a JSON object and nothing else. Every text field is a single string,',
  'not a list. Keys:',
  'title, symptoms, rootCause, resolution, and optionally affectedServices (array of',
  'strings) and timeline (array of objects with exactly the keys "ts" and "text").',
  'symptoms: what an engineer would have observed while the incident was live.',
  'rootCause: the underlying cause the authors identified.',
  'resolution: what actually fixed it.',
  'Summarise in your own words. Do not copy sentences verbatim from the article.',
  'Keep technical identifiers exactly as written — error codes, service names, API',
  'endpoints, file paths and versions. Summarising the prose around them is right;',
  'paraphrasing an identifier destroys the thing an engineer would search for.',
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
    // Groq retires model ids without warning — llama-3.3-70b-versatile was the
    // default until it started answering 404. Keep it in config, and check
    // GET /openai/v1/models when a run stops on a configuration error.
    this.model = opts.model ?? process.env.GROQ_MODEL ?? 'openai/gpt-oss-120b';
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
    // 404 is an unknown model, 401/403 a rejected key. All three are the same for
    // every url, so they stop the run instead of being counted 182 times.
    if (res.status === 404 || res.status === 401 || res.status === 403) {
      throw new ConfigurationError(res.status, `model ${this.model}`);
    }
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
