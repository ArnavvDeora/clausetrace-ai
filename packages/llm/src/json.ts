import type { z } from 'zod';
import { LlmInvalidOutputError, type Llm, type LlmRequest } from './types.js';

type Parsed<T> = { ok: true; value: T } | { ok: false; error: string };

function parse<S extends z.ZodTypeAny>(text: string, schema: S): Parsed<z.output<S>> {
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

/**
 * One repair round: models fix a shown mistake far more reliably than they avoid it.
 * Typed by the schema's *output*, so fields with defaults come back as present.
 */
export async function completeJson<S extends z.ZodTypeAny>(
  llm: Llm,
  req: Omit<LlmRequest, 'json'>,
  schema: S,
): Promise<{ value: z.output<S>; provider: string }> {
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
