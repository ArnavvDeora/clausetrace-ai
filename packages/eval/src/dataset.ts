import { readFile } from 'node:fs/promises';
import { z } from 'zod';
import { EntityTypeSchema } from '@clausetrace/shared';

export const AnnotatedSpanSchema = z
  .object({
    type: EntityTypeSchema,
    start: z.number().int().min(0),
    end: z.number().int().min(0),
    value: z.string(),
  })
  .refine((s) => s.end > s.start, { message: 'span end must follow its start' });
export type AnnotatedSpan = z.infer<typeof AnnotatedSpanSchema>;

export const BenchmarkSegmentSchema = z.object({
  id: z.string().min(1),
  text: z.string().min(1),
  split: z.enum(['dev', 'test']),
  /** Who annotated it. Without this, Cohen's κ cannot be computed at all. */
  annotator: z.string().min(1),
  entities: z.array(AnnotatedSpanSchema),
});
export type BenchmarkSegment = z.infer<typeof BenchmarkSegmentSchema>;

export const BenchmarkQuerySchema = z.object({
  id: z.string().min(1),
  split: z.enum(['dev', 'test']),
  situationText: z.string().min(1),
  entities: z.array(z.object({ type: EntityTypeSchema, canonicalValue: z.string().min(1) })),
  /** knowledge_docs.source_url values. A query with none cannot be scored. */
  relevant: z.array(z.string().min(1)).min(1),
});
export type BenchmarkQuery = z.infer<typeof BenchmarkQuerySchema>;

async function loadJsonl<T>(path: string, schema: z.ZodType<T>): Promise<T[]> {
  let raw: string;
  try {
    raw = await readFile(path, 'utf8');
  } catch {
    // The harness must run before the benchmark exists, so annotation can start
    // against real output rather than a promise.
    return [];
  }

  const records: T[] = [];
  const lines = raw.split(/\r?\n/);

  for (const [index, line] of lines.entries()) {
    if (line.trim() === '') continue;
    const parsed = schema.safeParse(JSON.parse(line));
    if (!parsed.success) {
      throw new Error(`invalid benchmark record at line ${index + 1}: ${parsed.error.message}`);
    }
    records.push(parsed.data);
  }

  return records;
}

export function loadSegments(path: string): Promise<BenchmarkSegment[]> {
  return loadJsonl(path, BenchmarkSegmentSchema);
}

export function loadQueries(path: string): Promise<BenchmarkQuery[]> {
  return loadJsonl(path, BenchmarkQuerySchema);
}

export function bySplit<T extends { split: string }>(items: T[], split: 'dev' | 'test'): T[] {
  return items.filter((item) => item.split === split);
}

/**
 * §7.7 requires the test split be touched once, at the end. Enforced rather than
 * trusted: a discipline that depends on remembering quietly lapses under deadline,
 * and this one decides whether the headline numbers mean anything.
 */
export function requireFinalForTest(split: string, argv: string[]): void {
  if (split !== 'test') return;
  if (argv.includes('--final')) return;
  throw new Error(
    'refusing to score the test split without --final. The test split is touched once, at the end (§7.7).',
  );
}
