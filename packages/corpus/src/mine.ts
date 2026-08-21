import { extractEntities, type EntityType } from '@clausetrace/extract';
import { fetchArticle } from './article.js';
import { contentHash } from './schema.js';
import { hasDoc, writeDoc } from './store.js';
import { ConfigurationError, RateLimitError, type StructurerPort } from './structurer.js';

export interface MineOptions {
  urls: string[];
  dir: string;
  structurer: StructurerPort;
  fetchImpl?: typeof fetch;
  force?: boolean;
  /** Minimum gap between requests, to stay inside a provider's per-minute limit. */
  minIntervalMs?: number;
  onProgress?: (url: string, outcome: 'mined' | 'skipped' | 'failed') => void;
}

/** One noisy page must not bloat the corpus or flatten IDF with its own junk. */
const MAX_ENTITIES_PER_DOC = 60;

function identifiersIn(text: string): Array<{ type: EntityType; canonicalValue: string }> {
  const seen = new Set<string>();
  const found: Array<{ type: EntityType; canonicalValue: string }> = [];
  for (const entity of extractEntities(text)) {
    const key = `${entity.type}:${entity.canonicalValue}`;
    if (seen.has(key)) continue;
    seen.add(key);
    found.push({ type: entity.type, canonicalValue: entity.canonicalValue });
    if (found.length === MAX_ENTITIES_PER_DOC) break;
  }
  return found;
}

export interface MineResult {
  mined: number;
  skipped: number;
  failed: Array<{ url: string; error: string }>;
  /** Why the run ended early, if it did. Null means it finished the list. */
  stopped: 'rate-limit' | 'configuration' | null;
  /** Urls never attempted, which the next run will pick up. */
  remaining: number;
}

/**
 * Sequential on purpose. Mining is a background job run a handful of times, and
 * hammering a dozen engineering blogs in parallel is both rude and a good way to
 * collect rate limits from Groq.
 */
export async function mineCorpus(opts: MineOptions): Promise<MineResult> {
  const result: MineResult = { mined: 0, skipped: 0, failed: [], stopped: null, remaining: 0 };
  let attempted = 0;
  let index = 0;

  for (const url of opts.urls) {
    index += 1;
    try {
      if (opts.force !== true && (await hasDoc(opts.dir, url))) {
        result.skipped += 1;
        opts.onProgress?.(url, 'skipped');
        continue;
      }

      // Paced before the request rather than after, and only once something has
      // actually been sent — skipped urls cost the provider nothing.
      if (opts.minIntervalMs !== undefined && attempted > 0) {
        await new Promise((resolve) => setTimeout(resolve, opts.minIntervalMs));
      }

      const article = await fetchArticle(url, opts.fetchImpl);
      attempted += 1;
      const fields = await opts.structurer.structure(article);

      const withoutHash = {
        ...fields,
        source: 'MINED_PUBLIC' as const,
        sourceUrl: url,
        entities: identifiersIn(article.text),
      };
      await writeDoc(opts.dir, { ...withoutHash, contentHash: contentHash(withoutHash) });

      result.mined += 1;
      opts.onProgress?.(url, 'mined');
    } catch (err: unknown) {
      // A quota refusal or a misconfiguration rejects every remaining url too, and
      // recording 150 identical failures would bury the one fact that matters.
      if (err instanceof RateLimitError || err instanceof ConfigurationError) {
        result.stopped = err instanceof RateLimitError ? 'rate-limit' : 'configuration';
        // The refused url wrote no document, so it is still outstanding — counting it
        // as done would under-report what the next run has left to do.
        result.remaining = opts.urls.length - index + 1;
        opts.onProgress?.(url, 'failed');
        return result;
      }

      // One unreachable blog must not cost the other 149 documents.
      result.failed.push({ url, error: err instanceof Error ? err.message : String(err) });
      opts.onProgress?.(url, 'failed');
    }
  }

  return result;
}
