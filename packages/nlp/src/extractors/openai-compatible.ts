import { z } from 'zod';
import { ENTITY_TYPES, canonicalise, type EntityType } from '@clausetrace/extract';
import { normalise, type LiveEntity } from '../normalizer.js';
import type { EntityExtractor, PipelineSegment } from './port.js';

const ModelAnswerSchema = z.object({
  entities: z.array(
    z.object({
      type: z.string(),
      value: z.string(),
      confidence: z.number().min(0).max(1).default(0.5),
    }),
  ),
});

const ChatCompletionSchema = z.object({
  choices: z.array(z.object({ message: z.object({ content: z.string() }) })).min(1),
});

const SYSTEM_PROMPT = [
  'You extract technical entities from incident call transcript lines.',
  'Reply with JSON: {"entities":[{"type","value","confidence"}]} and nothing else.',
  `type is one of: ${ENTITY_TYPES.join(', ')}.`,
  'value must be copied exactly from the transcript, character for character.',
  'Do not invent entities. If a line contains none, return an empty array.',
].join(' ');

export interface OpenAiCompatibleExtractorOptions {
  /** Omitted for a local server: Ollama has no auth and rejects nothing. */
  apiKey?: string;
  model?: string;
  baseUrl?: string;
  /** Which provider this is, for the log line when the fallback takes over. */
  name?: string;
  fetchImpl?: typeof fetch;
}

/**
 * Groq and Ollama both serve OpenAI's chat-completions API, so the provider is
 * configuration rather than code. Named for the protocol it speaks: a reader
 * deciding whether incident text leaves the building should not have to know that a
 * class called Groq-something is what runs when the provider is local (§6).
 */
export class OpenAiCompatibleEntityExtractor implements EntityExtractor {
  readonly name: string;
  readonly degraded = false;

  private readonly apiKey: string | undefined;
  private readonly model: string;
  private readonly baseUrl: string;
  private readonly fetchImpl: typeof fetch;

  constructor(opts: OpenAiCompatibleExtractorOptions) {
    this.apiKey = opts.apiKey;
    this.model = opts.model ?? process.env.GROQ_NER_MODEL ?? 'openai/gpt-oss-20b';
    this.baseUrl = opts.baseUrl ?? 'https://api.groq.com/openai/v1';
    this.name = opts.name ?? 'llm';
    this.fetchImpl = opts.fetchImpl ?? fetch;
  }

  /**
   * Throws on a provider failure. Returning an empty list instead would be
   * indistinguishable from a segment that genuinely contained no entities, so an
   * outage looked exactly like quiet and nobody was told. The policy that a failure
   * must never interrupt the call lives in `withFallback`, which catches this and
   * extracts the batch with regex.
   */
  async extract(segments: PipelineSegment[]): Promise<LiveEntity[]> {
    if (segments.length === 0) return [];
    return normalise(this.locate(await this.ask(segments), segments));
  }

  private async ask(segments: PipelineSegment[]): Promise<z.infer<typeof ModelAnswerSchema>> {
    const res = await this.fetchImpl(`${this.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(this.apiKey === undefined || this.apiKey === ''
          ? {}
          : { authorization: `Bearer ${this.apiKey}` }),
      },
      body: JSON.stringify({
        model: this.model,
        temperature: 0,
        response_format: { type: 'json_object' },
        messages: [
          { role: 'system', content: SYSTEM_PROMPT },
          { role: 'user', content: segments.map((s) => s.text).join('\n') },
        ],
      }),
    });

    if (!res.ok) throw new Error(`ner call failed: ${res.status}`);
    const envelope = ChatCompletionSchema.parse(await res.json());
    const [choice] = envelope.choices;
    if (choice === undefined) throw new Error('the model returned no choices');
    return ModelAnswerSchema.parse(JSON.parse(choice.message.content));
  }

  /**
   * Offsets are computed here, not requested from the model: a model asked for
   * character positions returns plausible wrong ones, and a wrong offset highlights
   * the wrong words. A value that appears in no segment is a hallucination and is
   * dropped — an invented entity drives retrieval and shows up in the rail as though
   * somebody said it.
   */
  private locate(
    answer: z.infer<typeof ModelAnswerSchema>,
    segments: PipelineSegment[],
  ): LiveEntity[] {
    const found: LiveEntity[] = [];

    for (const raw of answer.entities) {
      if (!(ENTITY_TYPES as readonly string[]).includes(raw.type)) continue;
      const type = raw.type as EntityType;

      for (const segment of segments) {
        const at = segment.text.indexOf(raw.value);
        if (at === -1) continue;
        found.push({
          type,
          canonicalValue: canonicalise(type, raw.value),
          rawValue: raw.value,
          confidence: raw.confidence,
          mentions: [
            { segmentId: segment.segmentId, charStart: at, charEnd: at + raw.value.length },
          ],
        });
      }
    }

    return found;
  }
}
