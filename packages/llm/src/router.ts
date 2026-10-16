import { LlmUnavailableError, ProviderError, type Llm, type LlmProvider } from './types.js';

export interface RouterOptions {
  providers: LlmProvider[];
  timeoutMs?: number;
  /** A rate limit that clears within this is worth waiting for; a longer one is not. */
  maxRetryWaitMs?: number;
  onFailure?: (provider: string, err: unknown) => void;
  sleep?: (ms: number) => Promise<void>;
}

const message = (err: unknown): string => (err instanceof Error ? err.message : String(err));

export function createRouter(opts: RouterOptions): Llm {
  const timeoutMs = opts.timeoutMs ?? 8_000;
  const maxRetryWaitMs = opts.maxRetryWaitMs ?? 2_000;
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));

  return {
    async complete(req) {
      const failures: string[] = [];
      for (const provider of opts.providers) {
        for (let attempt = 0; attempt < 2; attempt++) {
          try {
            return {
              text: await provider.complete(req, AbortSignal.timeout(timeoutMs)),
              provider: provider.name,
            };
          } catch (err: unknown) {
            opts.onFailure?.(provider.name, err);
            failures.push(`${provider.name}: ${message(err)}`);
            const wait =
              err instanceof ProviderError && err.status === 429 ? err.retryAfterMs : null;
            if (attempt === 0 && wait !== null && wait <= maxRetryWaitMs) {
              await sleep(wait);
              continue;
            }
            break;
          }
        }
      }
      throw new LlmUnavailableError(failures);
    },
  };
}
