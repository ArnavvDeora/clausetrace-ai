import { describe, it, expect, beforeAll } from 'vitest';
import { loadEmbedder, toVectorLiteral, EMBEDDING_DIM, type Embedder } from '../src/index.js';

let embedder: Embedder;

// Loading the ONNX session is slow once and fast after; every test shares one.
beforeAll(async () => {
  embedder = await loadEmbedder();
}, 120000);

function cosine(a: Float32Array, b: Float32Array): number {
  let dot = 0;
  for (let i = 0; i < a.length; i++) dot += a[i] * b[i];
  return dot; // vectors are L2-normalised, so the dot product is the cosine
}

describe('embedder', () => {
  it('produces a 384-dimension vector', async () => {
    const v = await embedder.embed('connection pool exhausted');
    expect(v.length).toBe(EMBEDDING_DIM);
  });

  it('is deterministic for the same input', async () => {
    const a = await embedder.embed('the database ran out of connections');
    const b = await embedder.embed('the database ran out of connections');
    expect(Array.from(a)).toEqual(Array.from(b));
  });

  it('returns normalised vectors', async () => {
    const v = await embedder.embed('checkout is returning 503s');
    expect(cosine(v, v)).toBeCloseTo(1, 4);
  });

  it('scores a paraphrase above an unrelated sentence', async () => {
    const query = await embedder.embed('the connection pool ran dry');
    const paraphrase = await embedder.embed('database connection pool exhaustion');
    const unrelated = await embedder.embed('the office coffee machine is broken');
    expect(cosine(query, paraphrase)).toBeGreaterThan(cosine(query, unrelated));
  });
});

describe('toVectorLiteral', () => {
  it('formats a vector the way pgvector parses it', () => {
    expect(toVectorLiteral(Float32Array.from([1, 0.5, -0.25]))).toBe('[1,0.5,-0.25]');
  });
});
