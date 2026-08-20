import { createHash } from 'node:crypto';
import { z } from 'zod';

export const CorpusDocSchema = z.object({
  source: z.enum(['MINED_PUBLIC', 'SYNTHETIC', 'AUTHORED']),
  title: z.string().min(1),
  symptoms: z.string().min(1),
  rootCause: z.string().min(1),
  resolution: z.string().min(1),
  timeline: z.array(z.object({ ts: z.string(), text: z.string() })).optional(),
  affectedServices: z.array(z.string()).optional(),
  sourceUrl: z.string().url(),
  contentHash: z.string().min(1),
});

export type CorpusDoc = z.infer<typeof CorpusDocSchema>;

/**
 * Identifies the structured content, not the page. Re-mining a URL whose article
 * changed produces a different hash, which is how the seeder knows to update the
 * row rather than skip it.
 */
export function contentHash(doc: Omit<CorpusDoc, 'contentHash'>): string {
  const material = [doc.sourceUrl, doc.title, doc.symptoms, doc.rootCause, doc.resolution].join(' ');
  return createHash('sha256').update(material).digest('hex').slice(0, 16);
}
