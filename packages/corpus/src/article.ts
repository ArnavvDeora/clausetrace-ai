import { JSDOM } from 'jsdom';
import { Readability } from '@mozilla/readability';

export interface Article {
  title: string;
  text: string;
}

/** Below this, the page is a cookie wall, a redirect stub or an index — not a post-mortem. */
const MIN_CHARS = 500;

const USER_AGENT = 'clausetrace-corpus-miner (+https://github.com/ArnavvDeora/clausetrace-ai)';

export async function fetchArticle(url: string, fetchImpl: typeof fetch = fetch): Promise<Article> {
  const res = await fetchImpl(url, { headers: { 'user-agent': USER_AGENT } });
  if (!res.ok) throw new Error(`fetch failed for ${url}: ${res.status}`);

  const dom = new JSDOM(await res.text(), { url });
  const parsed = new Readability(dom.window.document).parse();
  const text = parsed?.textContent?.trim() ?? '';

  if (text.length < MIN_CHARS) {
    throw new Error(`article too short (${text.length} chars) for ${url}`);
  }

  return { title: (parsed?.title ?? '').trim(), text };
}
