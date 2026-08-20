import { describe, it, expect, afterEach } from 'vitest';
import { fetchArticle } from '../src/index.js';
import { startPageServer, postMortemHtml } from './fakes/page-server.js';

let close: (() => Promise<void>) | undefined;

afterEach(async () => {
  await close?.();
  close = undefined;
});

const LONG =
  'The connection pool was exhausted and checkout returned 503 for eleven minutes. '.repeat(12);

describe('fetchArticle', () => {
  it('returns the article title and body text', async () => {
    const server = await startPageServer({
      '/pm': { body: postMortemHtml('Checkout outage', [LONG]) },
    });
    close = server.close;

    const article = await fetchArticle(`${server.baseUrl}/pm`);

    expect(article.title).toBe('Checkout outage');
    expect(article.text).toContain('connection pool was exhausted');
  });

  it('strips navigation and footer chrome', async () => {
    const server = await startPageServer({
      '/pm': { body: postMortemHtml('Checkout outage', [LONG]) },
    });
    close = server.close;

    const article = await fetchArticle(`${server.baseUrl}/pm`);

    expect(article.text).not.toContain('site navigation');
    expect(article.text).not.toContain('cookie banner');
  });

  it('throws on a non-200 response', async () => {
    const server = await startPageServer({ '/gone': { status: 410, body: 'gone' } });
    close = server.close;

    await expect(fetchArticle(`${server.baseUrl}/gone`)).rejects.toThrow(/410/);
  });

  it('throws when the page has too little text to be a post-mortem', async () => {
    const server = await startPageServer({
      '/thin': { body: postMortemHtml('Consent required', ['Accept cookies to continue.']) },
    });
    close = server.close;

    await expect(fetchArticle(`${server.baseUrl}/thin`)).rejects.toThrow(/too short/);
  });
});
