import {
  OpenAiCompatibleEntityExtractor,
  RegexEntityExtractor,
  defaultOllamaBaseUrl,
  withFallback,
  type EntityExtractor,
} from '@clausetrace/nlp';

const DEFAULT_OLLAMA_NER_MODEL = 'llama3.1:8b';
const GROQ_BASE_URL = 'https://api.groq.com/openai/v1';

interface Chosen {
  baseUrl: string;
  model: string;
  name: string;
  apiKey?: string;
}

/**
 * The provider flag is checked before any key: it is an egress decision, and a key
 * left in the environment must not send the transcript somewhere the operator has
 * said it must not go (§6).
 */
function resolve(env: NodeJS.ProcessEnv): Chosen | null {
  if (env.NER_PROVIDER === 'ollama') {
    return {
      baseUrl: env.OLLAMA_BASE_URL ?? defaultOllamaBaseUrl(),
      model: env.OLLAMA_NER_MODEL ?? DEFAULT_OLLAMA_NER_MODEL,
      name: 'ollama',
    };
  }

  const key = env.GROQ_API_KEY;
  // Starting with a broken extractor and finding out per segment is worse than
  // starting with the one that works.
  if (env.NER_PROVIDER !== 'groq' || key === undefined || key === '') return null;

  return {
    baseUrl: env.GROQ_BASE_URL ?? GROQ_BASE_URL,
    model: env.GROQ_NER_MODEL ?? 'openai/gpt-oss-20b',
    name: 'groq',
    apiKey: key,
  };
}

/**
 * Built per incident (§5.4 level 3): the handover to regex is permanent once it
 * happens, and a provider outage during one incident should not condemn the next.
 */
export function chooseExtractor(
  env: NodeJS.ProcessEnv,
  onFallback: (err: unknown) => void,
): EntityExtractor {
  const chosen = resolve(env);
  if (chosen === null) return new RegexEntityExtractor();

  return withFallback({
    primary: new OpenAiCompatibleEntityExtractor(chosen),
    fallback: new RegexEntityExtractor(),
    onFallback,
  });
}

/**
 * Where entity extraction would send transcript text, or null when it sends it
 * nowhere. §6's egress control is a claim about where bytes go, so it is something
 * the operator can read back and a test can check rather than a paragraph.
 */
export function extractorEndpoint(env: NodeJS.ProcessEnv): string | null {
  return resolve(env)?.baseUrl ?? null;
}
