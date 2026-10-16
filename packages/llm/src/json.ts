import type { z } from 'zod';
import { LlmInvalidOutputError, type Llm, type LlmRequest } from './types.js';

type Parsed<T> = { ok: true; value: T } | { ok: false; error: string };

function parse<T>(text: string, schema: z.ZodType<T>): Parsed<T> {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return { ok: false, error: 'the reply was not JSON' };
  }
  const result = schema.safeParse(json);
  return result.success
    ? { ok: true, value: result.data }
    : {
        ok: false,
        error: result.error.issues
          .map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`)
          .join('; '),
      };
}

/** One repair round: models fix a shown mistake far more reliably than they avoid it. */
export async function completeJson<T>(
  llm: Llm,
  req: Omit<LlmRequest, 'json'>,
  schema: z.ZodType<T>,
): Promise<{ value: T; provider: string }> {
  const first = await llm.complete({ ...req, json: true });
  const parsed = parse(first.text, schema);
  if (parsed.ok) return { value: parsed.value, provider: first.provider };

  const second = await llm.complete({
    ...req,
    json: true,
    messages: [
      ...req.messages,
      { role: 'assistant', content: first.text },
      {
        role: 'user',
        content: `That reply was invalid: ${parsed.error}. Reply again with corrected JSON only.`,
      },
    ],
  });
  const reparsed = parse(second.text, schema);
  if (reparsed.ok) return { value: reparsed.value, provider: second.provider };
  throw new LlmInvalidOutputError(reparsed.error);
}
