import { TemplateGenerator } from './template.js';
import { OpenAiCompatiblePostmortemGenerator } from './openai-compatible.js';
import type { Postmortem, PostmortemGenerator, PostmortemInput } from './types.js';

/**
 * Every failure lands in the same place: no key, a quota refusal, a dead socket, a
 * reply that will not validate twice. Coverage is the guarantee, so the only question
 * this answers is which path produced the document — never whether there is one.
 */
export async function generateWithFallback(
  primary: PostmortemGenerator,
  input: PostmortemInput,
): Promise<{ postmortem: Postmortem; generatedBy: 'llm' | 'template_fallback' }> {
  if (primary.name === 'template_fallback') {
    return { postmortem: await primary.generate(input), generatedBy: 'template_fallback' };
  }

  try {
    return { postmortem: await primary.generate(input), generatedBy: 'llm' };
  } catch {
    return {
      postmortem: await new TemplateGenerator().generate(input),
      generatedBy: 'template_fallback',
    };
  }
}

/**
 * Loopback by default (§6): the local build is the one that claims no incident
 * content leaves the deployment, so its default destination has to be inside it.
 */
export function defaultOllamaBaseUrl(): string {
  return process.env.OLLAMA_BASE_URL ?? 'http://127.0.0.1:11434/v1';
}

const DEFAULT_OLLAMA_MODEL = 'llama3.1:8b';

export function chooseGenerator(env: NodeJS.ProcessEnv): PostmortemGenerator {
  // Checked before the key: the flag is an egress decision, and a key left in the
  // environment must not quietly send the transcript somewhere the operator has
  // said it must not go.
  if (env.LLM_PROVIDER === 'ollama') {
    return new OpenAiCompatiblePostmortemGenerator({
      baseUrl: env.OLLAMA_BASE_URL ?? defaultOllamaBaseUrl(),
      model: env.OLLAMA_POSTMORTEM_MODEL ?? DEFAULT_OLLAMA_MODEL,
    });
  }

  const key = env.GROQ_API_KEY;
  return key === undefined || key === ''
    ? new TemplateGenerator()
    : new OpenAiCompatiblePostmortemGenerator({ apiKey: key });
}
