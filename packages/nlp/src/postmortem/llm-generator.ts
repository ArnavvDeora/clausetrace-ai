import { completeJson, type Llm } from '@clausetrace/llm';
import { PostmortemSchema, SYSTEM_PROMPT, render } from './openai-compatible.js';
import type { Postmortem, PostmortemGenerator, PostmortemInput } from './types.js';

/**
 * The same prompt and schema as the direct client, behind the router's timeout and
 * fallback chain — so a hung provider cannot hold a closed meeting's document hostage.
 * Throws on failure; the caller's generateWithFallback decides to use the template.
 */
export class LlmPostmortemGenerator implements PostmortemGenerator {
  readonly name = 'llm';

  constructor(private readonly llm: Llm) {}

  async generate(input: PostmortemInput): Promise<Postmortem> {
    const { value } = await completeJson(
      this.llm,
      {
        tag: 'postmortem',
        maxTokens: 2000,
        messages: [
          { role: 'system', content: SYSTEM_PROMPT },
          { role: 'user', content: render(input) },
        ],
      },
      PostmortemSchema,
    );
    return value;
  }
}
