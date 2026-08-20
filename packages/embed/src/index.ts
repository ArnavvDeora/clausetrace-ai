import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { pipeline, env, type FeatureExtractionPipeline } from '@huggingface/transformers';

export const EMBEDDING_DIM = 384;

const MODEL_ID = 'Xenova/all-MiniLM-L6-v2';

// Resolved relative to this module so it works from src/ (Vitest), dist/ and Docker.
// Both src/ and dist/ sit three levels below the repo root.
const here = dirname(fileURLToPath(import.meta.url));
const DEFAULT_ROOT = join(here, '..', '..', '..', 'models');

export interface Embedder {
  embed(text: string): Promise<Float32Array>;
}

/**
 * Loads the model from disk only. Remote loading is disabled outright: a silent
 * HuggingFace download in production would put a multi-second fetch in front of a
 * search that has a 2 s p95 budget. Run `pnpm models` if the load fails.
 */
export async function loadEmbedder(modelRoot: string = DEFAULT_ROOT): Promise<Embedder> {
  env.allowRemoteModels = false;
  env.localModelPath = modelRoot;

  const extract: FeatureExtractionPipeline = await pipeline('feature-extraction', MODEL_ID, {
    dtype: 'q8',
  });

  return {
    async embed(text: string): Promise<Float32Array> {
      const output = await extract(text, { pooling: 'mean', normalize: true });
      return Float32Array.from(output.data as Float32Array);
    },
  };
}

/** pgvector parses this as a vector when bound to a `$n::vector` placeholder. */
export function toVectorLiteral(v: Float32Array): string {
  return `[${Array.from(v).join(',')}]`;
}
