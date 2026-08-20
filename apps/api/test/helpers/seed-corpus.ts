import type { Pool } from 'pg';
import {
  chunkTexts,
  upsertKnowledgeDoc,
  replaceChunks,
  replaceDocEntities,
  refreshIdf,
  type KnowledgeDocInput,
} from '../../src/db/knowledge.js';

export const TEST_URL_PREFIX = 'https://example.test/retrieval/';

export const DOCS: KnowledgeDocInput[] = [
  {
    source: 'MINED_PUBLIC',
    title: 'Checkout pool exhaustion',
    symptoms: 'checkout-api returned ERR_9001 and latency climbed past thirty seconds',
    rootCause: 'a deploy halved the database connection pool during peak traffic',
    resolution: 'rolled the deploy back and raised the pool ceiling',
    sourceUrl: `${TEST_URL_PREFIX}pool`,
    contentHash: 'h-pool',
  },
  {
    source: 'MINED_PUBLIC',
    title: 'Certificate expiry in payment-svc',
    symptoms: 'payment-svc refused every TLS handshake after midnight',
    rootCause: 'the intermediate certificate expired and renewal automation was disabled',
    resolution: 'reissued the certificate and re-enabled automatic renewal',
    sourceUrl: `${TEST_URL_PREFIX}cert`,
    contentHash: 'h-cert',
  },
  {
    source: 'MINED_PUBLIC',
    title: 'Cache stampede on the home page',
    symptoms: 'origin traffic multiplied by forty when the cache was flushed',
    rootCause: 'no request coalescing in front of an expensive query',
    resolution: 'added single-flight coalescing and a jittered TTL',
    sourceUrl: `${TEST_URL_PREFIX}cache`,
    contentHash: 'h-cache',
  },
];

/**
 * Embeddings here are deterministic pseudo-vectors, not real ones: the arm tests care
 * about ranking mechanics, and a real model would make them slow and dependent on the
 * model file. `packages/embed` is where embedding quality is tested.
 */
export function fakeVector(seed: string): Float32Array {
  let h = 0;
  for (const ch of seed) h = (h * 31 + ch.charCodeAt(0)) % 9973;
  const v = Float32Array.from({ length: 384 }, (_, i) => Math.sin((h + i) / 37));
  let norm = 0;
  for (const x of v) norm += x * x;
  norm = Math.sqrt(norm);
  return v.map((x) => x / norm);
}

export async function seedTestCorpus(pool: Pool): Promise<Record<string, string>> {
  const ids: Record<string, string> = {};

  for (const doc of DOCS) {
    const { id } = await upsertKnowledgeDoc(pool, doc);
    await replaceChunks(
      pool,
      id,
      chunkTexts(doc).map((c) => ({ ...c, embedding: fakeVector(c.text) })),
    );
    await replaceDocEntities(pool, id, [doc.title, doc.symptoms, doc.rootCause].join(' '));
    ids[doc.sourceUrl.replace(TEST_URL_PREFIX, '')] = id;
  }

  await refreshIdf(pool);
  return ids;
}

export async function clearTestCorpus(pool: Pool): Promise<void> {
  await pool.query('delete from knowledge_docs where source_url like $1', [`${TEST_URL_PREFIX}%`]);
}
