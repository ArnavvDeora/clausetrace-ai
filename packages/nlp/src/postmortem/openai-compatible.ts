import { z } from 'zod';
import type { Postmortem, PostmortemGenerator, PostmortemInput } from './types.js';

export const PostmortemSchema = z.object({
  summary: z.string().min(1),
  symptoms: z.string().min(1),
  rootCause: z.string().min(1),
  resolution: z.string().min(1),
  timeline: z.array(z.object({ ts: z.string(), text: z.string() })).default([]),
  actionItems: z.array(z.string()).default([]),
  affectedServices: z.array(z.string()).default([]),
});

const ChatCompletionSchema = z.object({
  choices: z.array(z.object({ message: z.object({ content: z.string() }) })).min(1),
});

export const SYSTEM_PROMPT = [
  'You write an incident post-mortem from a war-room transcript.',
  'Reply with a JSON object and nothing else, with keys: summary, symptoms, rootCause,',
  'resolution, timeline (array of {ts,text}), actionItems (array of strings) and',
  'affectedServices (array of strings).',
  'symptoms: only what was observed while the incident was live — not the fix.',
  'rootCause: the underlying cause, or say plainly that the transcript does not state it.',
  'resolution: what actually ended the incident.',
  'Keep technical identifiers exactly as written.',
].join(' ');

/** The incident detail is spread through the whole call, so this budget is generous. */
const MAX_TRANSCRIPT_CHARS = 24000;

export interface OpenAiCompatibleGeneratorOptions {
  /** Omitted for a local server: Ollama has no auth and rejects nothing. */
  apiKey?: string;
  model?: string;
  baseUrl?: string;
  fetchImpl?: typeof fetch;
}

export function render(input: PostmortemInput): string {
  const transcript = input.transcript
    .map((t) => (t.speaker === null ? t.text : `${t.speaker}: ${t.text}`))
    .join('\n')
    .slice(0, MAX_TRANSCRIPT_CHARS);

  const entities = input.entities.map((e) => `${e.type}=${e.canonicalValue}`).join(', ');
  const matches = input.matches.map((m) => `${m.title}: ${m.resolution}`).join('\n');

  return [
    `Incident: ${input.title} (${input.severity})`,
    `Duration: ${Math.round(input.mttrSeconds / 60)} minutes`,
    entities === '' ? '' : `Entities observed: ${entities}`,
    matches === '' ? '' : `Similar prior incidents:\n${matches}`,
    `Transcript:\n${transcript}`,
  ]
    .filter((part) => part !== '')
    .join('\n\n');
}

export class OpenAiCompatiblePostmortemGenerator implements PostmortemGenerator {
  readonly name = 'llm';

  private readonly apiKey: string | undefined;
  private readonly model: string;
  private readonly baseUrl: string;
  private readonly fetchImpl: typeof fetch;

  constructor(opts: OpenAiCompatibleGeneratorOptions) {
    this.apiKey = opts.apiKey;
    this.model = opts.model ?? process.env.GROQ_POSTMORTEM_MODEL ?? 'openai/gpt-oss-120b';
    this.baseUrl = opts.baseUrl ?? 'https://api.groq.com/openai/v1';
    this.fetchImpl = opts.fetchImpl ?? fetch;
  }

  /**
   * Throws on failure rather than falling back here: the decision to accept a lesser
   * document belongs to the caller, and `generated_by` has to record which happened.
   */
  async generate(input: PostmortemInput): Promise<Postmortem> {
    const user = render(input);

    const first = await this.ask(user);
    const parsed = PostmortemSchema.safeParse(first);
    if (parsed.success) return parsed.data;

    // One repair attempt, carrying the failure. A bare "try again" wastes the retry.
    const repair = await this.ask(
      `${user}\n\nYour previous reply was rejected: ${parsed.error.message}\nReply again with every required key.`,
    );
    return PostmortemSchema.parse(repair);
  }

  private async ask(user: string): Promise<unknown> {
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
          { role: 'user', content: user },
        ],
      }),
    });

    if (!res.ok) throw new Error(`post-mortem call failed: ${res.status}`);
    const envelope = ChatCompletionSchema.parse(await res.json());
    const [choice] = envelope.choices;
    if (choice === undefined) throw new Error('the model returned no choices');

    try {
      return JSON.parse(choice.message.content);
    } catch {
      throw new Error('the model did not return json');
    }
  }
}
