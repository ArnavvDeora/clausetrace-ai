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

/**
 * Vitest runs test files in parallel against one database, and retrieval ranking is
 * global. Each file therefore seeds its own namespace: without it, one file's
 * clearTestCorpus deletes the corpus another file is mid-way through querying.
 */
export function urlFor(namespace: string, slug: string): string {
  return `${TEST_URL_PREFIX}${namespace}/${slug}`;
}

export const DOCS: KnowledgeDocInput[] = [
  {
    source: 'MINED_PUBLIC',
    title: 'Checkout pool exhaustion',
    symptoms: 'checkout-api returned ERR_9001 and latency climbed past thirty seconds',
    rootCause: 'a deploy halved the database connection pool during peak traffic',
    resolution: 'rolled the deploy back and raised the pool ceiling',
    sourceUrl: 'pool',
    contentHash: 'h-pool',
  },
  {
    source: 'MINED_PUBLIC',
    title: 'Certificate expiry in payment-svc',
    symptoms: 'payment-svc refused every TLS handshake after midnight',
    rootCause: 'the intermediate certificate expired and renewal automation was disabled',
    resolution: 'reissued the certificate and re-enabled automatic renewal',
    sourceUrl: 'cert',
    contentHash: 'h-cert',
  },
  {
    source: 'MINED_PUBLIC',
    title: 'Cache stampede on the home page',
    symptoms: 'origin traffic multiplied by forty when the cache was flushed',
    rootCause: 'no request coalescing in front of an expensive query',
    resolution: 'added single-flight coalescing and a jittered TTL',
    sourceUrl: 'cache',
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

/** The documents as seeded for a namespace, with fully qualified urls. */
export function docsFor(namespace: string): KnowledgeDocInput[] {
  return DOCS.map((doc) => ({
    ...doc,
    sourceUrl: urlFor(namespace, doc.sourceUrl),
    contentHash: `${doc.contentHash}-${namespace}`,
  }));
}

export async function seedTestCorpus(
  pool: Pool,
  namespace: string,
): Promise<Record<string, string>> {
  const ids: Record<string, string> = {};

  for (const doc of docsFor(namespace)) {
    const { id } = await upsertKnowledgeDoc(pool, doc);
    await replaceChunks(
      pool,
      id,
      chunkTexts(doc).map((c) => ({ ...c, embedding: fakeVector(c.text) })),
    );
    await replaceDocEntities(pool, id, [doc.title, doc.symptoms, doc.rootCause].join(' '));
    ids[doc.sourceUrl.replace(urlFor(namespace, ''), '')] = id;
  }

  await refreshIdf(pool);
  return ids;
}

export async function clearTestCorpus(pool: Pool, namespace: string): Promise<void> {
  await pool.query('delete from knowledge_docs where source_url like $1', [
    `${urlFor(namespace, '')}%`,
  ]);
}
