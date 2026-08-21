import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import {
  mineCorpus,
  readDocs,
  RateLimitError,
  ConfigurationError,
  type StructurerPort,
  type Article,
} from '../src/index.js';
import { startPageServer, postMortemHtml } from './fakes/page-server.js';

let dir: string;
let close: (() => Promise<void>) | undefined;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'mine-'));
});
afterEach(async () => {
  await close?.();
  close = undefined;
  await rm(dir, { recursive: true, force: true });
});

const LONG = 'Checkout returned 503 for eleven minutes after the deploy halved the pool. '.repeat(12);

function fakeStructurer(): StructurerPort & { calls: Article[] } {
  const calls: Article[] = [];
  return {
    calls,
    async structure(article: Article) {
      calls.push(article);
      return {
        title: article.title,
        symptoms: 'Checkout returned 503.',
        rootCause: 'The pool was halved by a deploy.',
        resolution: 'Rolled the deploy back.',
      };
    },
  };
}

describe('mineCorpus', () => {
  it('writes one validated document per url', async () => {
    const server = await startPageServer({
      '/a': { body: postMortemHtml('A outage', [LONG]) },
      '/b': { body: postMortemHtml('B outage', [LONG]) },
    });
    close = server.close;

    const result = await mineCorpus({
      urls: [`${server.baseUrl}/a`, `${server.baseUrl}/b`],
      dir,
      structurer: fakeStructurer(),
    });

    expect(result.mined).toBe(2);
    const docs = await readDocs(dir);
    expect(docs).toHaveLength(2);
    expect(docs[0].source).toBe('MINED_PUBLIC');
    expect(docs[0].contentHash).toMatch(/^[0-9a-f]{16}$/);
  });

  it('records the source url on every document', async () => {
    const server = await startPageServer({ '/a': { body: postMortemHtml('A outage', [LONG]) } });
    close = server.close;

    await mineCorpus({ urls: [`${server.baseUrl}/a`], dir, structurer: fakeStructurer() });

    const [doc] = await readDocs(dir);
    expect(doc.sourceUrl).toBe(`${server.baseUrl}/a`);
  });

  it('skips a url that has already been mined', async () => {
    const server = await startPageServer({ '/a': { body: postMortemHtml('A outage', [LONG]) } });
    close = server.close;
    const structurer = fakeStructurer();

    await mineCorpus({ urls: [`${server.baseUrl}/a`], dir, structurer });
    const second = await mineCorpus({ urls: [`${server.baseUrl}/a`], dir, structurer });

    expect(second.skipped).toBe(1);
    expect(second.mined).toBe(0);
    // The second run must not have paid for another LLM call.
    expect(structurer.calls).toHaveLength(1);
  });

  it('re-mines a url when force is set', async () => {
    const server = await startPageServer({ '/a': { body: postMortemHtml('A outage', [LONG]) } });
    close = server.close;
    const structurer = fakeStructurer();

    await mineCorpus({ urls: [`${server.baseUrl}/a`], dir, structurer });
    const second = await mineCorpus({ urls: [`${server.baseUrl}/a`], dir, structurer, force: true });

    expect(second.mined).toBe(1);
    expect(structurer.calls).toHaveLength(2);
  });

  it('isolates a failing url and keeps going', async () => {
    const server = await startPageServer({
      '/dead': { status: 500, body: 'boom' },
      '/ok': { body: postMortemHtml('Fine', [LONG]) },
    });
    close = server.close;

    const result = await mineCorpus({
      urls: [`${server.baseUrl}/dead`, `${server.baseUrl}/ok`],
      dir,
      structurer: fakeStructurer(),
    });

    expect(result.mined).toBe(1);
    expect(result.failed).toHaveLength(1);
    expect(result.failed[0].url).toContain('/dead');
    expect(await readDocs(dir)).toHaveLength(1);
  });

  it('reports progress per url', async () => {
    const server = await startPageServer({ '/a': { body: postMortemHtml('A outage', [LONG]) } });
    close = server.close;
    const seen: Array<[string, string]> = [];

    await mineCorpus({
      urls: [`${server.baseUrl}/a`],
      dir,
      structurer: fakeStructurer(),
      onProgress: (url, outcome) => seen.push([url, outcome]),
    });

    expect(seen).toEqual([[`${server.baseUrl}/a`, 'mined']]);
  });
});

describe('mineCorpus — free-tier limits', () => {
  function limitedStructurer(succeedFor: number): StructurerPort & { calls: number } {
    const state = {
      calls: 0,
      async structure(article: Article) {
        state.calls += 1;
        if (state.calls > succeedFor) throw new RateLimitError(429);
        return {
          title: article.title,
          symptoms: 'Checkout returned 503.',
          rootCause: 'The pool was halved by a deploy.',
          resolution: 'Rolled the deploy back.',
        };
      },
    };
    return state;
  }

  it('stops the run on a rate limit instead of attempting every remaining url', async () => {
    const server = await startPageServer({
      '/a': { body: postMortemHtml('A', [LONG]) },
      '/b': { body: postMortemHtml('B', [LONG]) },
      '/c': { body: postMortemHtml('C', [LONG]) },
      '/d': { body: postMortemHtml('D', [LONG]) },
    });
    close = server.close;
    const structurer = limitedStructurer(2);

    const result = await mineCorpus({
      urls: ['a', 'b', 'c', 'd'].map((p) => `${server.baseUrl}/${p}`),
      dir,
      structurer,
    });

    expect(result.mined).toBe(2);
    expect(result.stopped).toBe('rate-limit');
    // The third call hit the limit; the fourth url was never attempted.
    expect(structurer.calls).toBe(3);
    expect(result.remaining).toBe(2);
  });

  it('keeps what it mined before the limit, so the next run resumes', async () => {
    const server = await startPageServer({
      '/a': { body: postMortemHtml('A', [LONG]) },
      '/b': { body: postMortemHtml('B', [LONG]) },
    });
    close = server.close;

    await mineCorpus({
      urls: [`${server.baseUrl}/a`, `${server.baseUrl}/b`],
      dir,
      structurer: limitedStructurer(1),
    });

    expect(await readDocs(dir)).toHaveLength(1);
  });

  it('reports no stop reason on a clean run', async () => {
    const server = await startPageServer({ '/a': { body: postMortemHtml('A', [LONG]) } });
    close = server.close;

    const result = await mineCorpus({
      urls: [`${server.baseUrl}/a`],
      dir,
      structurer: limitedStructurer(10),
    });

    expect(result.stopped).toBeNull();
    expect(result.remaining).toBe(0);
  });

  it('paces requests when a minimum interval is set', async () => {
    const server = await startPageServer({
      '/a': { body: postMortemHtml('A', [LONG]) },
      '/b': { body: postMortemHtml('B', [LONG]) },
    });
    close = server.close;

    const started = Date.now();
    await mineCorpus({
      urls: [`${server.baseUrl}/a`, `${server.baseUrl}/b`],
      dir,
      structurer: limitedStructurer(10),
      minIntervalMs: 150,
    });

    // Only the gap between the two urls is paced, not the first request.
    expect(Date.now() - started).toBeGreaterThanOrEqual(150);
  });
});

describe('mineCorpus — configuration failures', () => {
  it('stops immediately when the provider says the model is unknown', async () => {
    const server = await startPageServer({
      '/a': { body: postMortemHtml('A', [LONG]) },
      '/b': { body: postMortemHtml('B', [LONG]) },
      '/c': { body: postMortemHtml('C', [LONG]) },
    });
    close = server.close;
    let calls = 0;

    const result = await mineCorpus({
      urls: ['a', 'b', 'c'].map((p) => `${server.baseUrl}/${p}`),
      dir,
      structurer: {
        async structure() {
          calls += 1;
          throw new ConfigurationError(404, 'model not found');
        },
      },
    });

    // A retired model id fails identically for every url; recording 182 of those
    // hides the single thing that needs fixing.
    expect(calls).toBe(1);
    expect(result.stopped).toBe('configuration');
    expect(result.remaining).toBe(3);
    expect(result.failed).toHaveLength(0);
  });
});

describe('mineCorpus — technical identifiers', () => {
  // Long enough to clear the thin-page guard, which exists to reject cookie walls.
  const ARTICLE_WITH_IDS = (
    'Checkout began returning ERR_5011 and HTTP 503. The pool in src/db/pool.ts was halved, ' +
    'and POST /api/checkout timed out for payment-svc customers. '
  ).repeat(8);

  it('extracts identifiers from the full article, not the summary', async () => {
    // The summary is deliberately identifier-free: the model is asked to summarise,
    // and summarising is what strips error codes and paths. The article still has
    // them, and the exact-overlap arm needs them.
    const server = await startPageServer({
      '/a': { body: postMortemHtml('Checkout outage', [ARTICLE_WITH_IDS]) },
    });
    close = server.close;

    await mineCorpus({ urls: [`${server.baseUrl}/a`], dir, structurer: fakeStructurer() });

    const [doc] = await readDocs(dir);
    const found = (doc.entities ?? []).map((e) => `${e.type}:${e.canonicalValue}`);
    expect(found).toContain('ERROR_CODE:ERR_5011');
    expect(found).toContain('ERROR_CODE:HTTP-503');
    expect(found).toContain('FILE_PATH:src/db/pool.ts');
    expect(found).toContain('API_ENDPOINT:POST /api/checkout');
    expect(found).toContain('SERVICE_NAME:payment-svc');
  });

  it('deduplicates repeated identifiers', async () => {
    const server = await startPageServer({
      '/a': { body: postMortemHtml('Checkout outage', [ARTICLE_WITH_IDS]) },
    });
    close = server.close;

    await mineCorpus({ urls: [`${server.baseUrl}/a`], dir, structurer: fakeStructurer() });

    const [doc] = await readDocs(dir);
    const codes = (doc.entities ?? []).filter((e) => e.canonicalValue === 'ERR_5011');
    expect(codes).toHaveLength(1);
  });

  it('records an empty list when an article carries no identifiers', async () => {
    const server = await startPageServer({
      '/a': { body: postMortemHtml('Quiet outage', [LONG]) },
    });
    close = server.close;

    await mineCorpus({ urls: [`${server.baseUrl}/a`], dir, structurer: fakeStructurer() });

    const [doc] = await readDocs(dir);
    expect(doc.entities).toEqual([]);
  });

  it('caps the identifier list so one noisy page cannot bloat the corpus', async () => {
    const many = Array.from({ length: 200 }, (_, i) => `ERR_${1000 + i}`).join(' ') + ' ' + LONG;
    const server = await startPageServer({ '/a': { body: postMortemHtml('Noisy', [many]) } });
    close = server.close;

    await mineCorpus({ urls: [`${server.baseUrl}/a`], dir, structurer: fakeStructurer() });

    const [doc] = await readDocs(dir);
    expect((doc.entities ?? []).length).toBeLessThanOrEqual(60);
  });
});
