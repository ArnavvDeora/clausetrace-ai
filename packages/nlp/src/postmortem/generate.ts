import { TemplateGenerator } from './template.js';
import { GroqPostmortemGenerator } from './groq.js';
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

export function chooseGenerator(env: NodeJS.ProcessEnv): PostmortemGenerator {
  const key = env.GROQ_API_KEY;
  return key === undefined || key === ''
    ? new TemplateGenerator()
    : new GroqPostmortemGenerator({ apiKey: key });
}
