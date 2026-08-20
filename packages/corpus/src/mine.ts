import { fetchArticle } from './article.js';
import { contentHash } from './schema.js';
import { hasDoc, writeDoc } from './store.js';
import type { StructurerPort } from './structurer.js';

export interface MineOptions {
  urls: string[];
  dir: string;
  structurer: StructurerPort;
  fetchImpl?: typeof fetch;
  force?: boolean;
  onProgress?: (url: string, outcome: 'mined' | 'skipped' | 'failed') => void;
}

export interface MineResult {
  mined: number;
  skipped: number;
  failed: Array<{ url: string; error: string }>;
}

/**
 * Sequential on purpose. Mining is a background job run a handful of times, and
 * hammering a dozen engineering blogs in parallel is both rude and a good way to
 * collect rate limits from Groq.
 */
export async function mineCorpus(opts: MineOptions): Promise<MineResult> {
  const result: MineResult = { mined: 0, skipped: 0, failed: [] };

  for (const url of opts.urls) {
    try {
      if (opts.force !== true && (await hasDoc(opts.dir, url))) {
        result.skipped += 1;
        opts.onProgress?.(url, 'skipped');
        continue;
      }

      const article = await fetchArticle(url, opts.fetchImpl);
      const fields = await opts.structurer.structure(article);

      const withoutHash = { ...fields, source: 'MINED_PUBLIC' as const, sourceUrl: url };
      await writeDoc(opts.dir, { ...withoutHash, contentHash: contentHash(withoutHash) });

      result.mined += 1;
      opts.onProgress?.(url, 'mined');
    } catch (err: unknown) {
      // One unreachable blog must not cost the other 149 documents.
      result.failed.push({ url, error: err instanceof Error ? err.message : String(err) });
      opts.onProgress?.(url, 'failed');
    }
  }

  return result;
}
