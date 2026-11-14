import { describe, it, expect } from 'vitest';
import { splitPassages, locatorOf, wordCount, MAX_WORDS } from '../../src/documents/split.js';

const words = (n: number, w = 'word') => Array.from({ length: n }, () => w).join(' ');

describe('locatorOf', () => {
  it('names the page and the heading when there are both', () => {
    expect(locatorOf(4, 'Retention')).toBe('p. 4 · Retention');
    expect(locatorOf(undefined, 'Retention')).toBe('Retention');
    expect(locatorOf(2, null)).toBe('p. 2');
    expect(locatorOf(undefined, null)).toBe('');
  });
});

describe('splitPassages', () => {
  it('packs short paragraphs together under their heading', () => {
    const out = splitPassages([
      { kind: 'heading', text: 'Retention' },
      { kind: 'paragraph', text: words(60) },
      { kind: 'paragraph', text: words(60) },
    ]);
    expect(out).toHaveLength(1);
    expect(out[0]!.locator).toBe('Retention');
    expect(wordCount(out[0]!.text)).toBe(120);
  });

  it('never lets a passage cross a heading', () => {
    const out = splitPassages([
      { kind: 'heading', text: 'Logs' },
      { kind: 'paragraph', text: 'Logs are kept for 90 days.' },
      { kind: 'heading', text: 'Backups' },
      { kind: 'paragraph', text: 'Backups are kept for a year.' },
    ]);
    expect(out.map((p) => p.locator)).toEqual(['Logs', 'Backups']);
  });

  it('never lets a passage cross a page', () => {
    const out = splitPassages([
      { kind: 'paragraph', text: 'First page text.', page: 1 },
      { kind: 'paragraph', text: 'Second page text.', page: 2 },
    ]);
    expect(out.map((p) => p.locator)).toEqual(['p. 1', 'p. 2']);
  });

  it('starts a new passage once the current one reaches the minimum', () => {
    const out = splitPassages([
      { kind: 'paragraph', text: words(160) },
      { kind: 'paragraph', text: words(40) },
    ]);
    expect(out.map((p) => wordCount(p.text))).toEqual([160, 40]);
  });

  it('breaks a long paragraph at sentence ends, each piece within the limit', () => {
    const sentence = `${words(39)} end.`;
    const out = splitPassages([{ kind: 'paragraph', text: Array.from({ length: 15 }, () => sentence).join(' ') }]);
    expect(out.length).toBeGreaterThan(1);
    for (const p of out) expect(wordCount(p.text)).toBeLessThanOrEqual(MAX_WORDS);
    expect(out.reduce((n, p) => n + wordCount(p.text), 0)).toBe(600);
    for (const p of out) expect(p.text.endsWith('end.')).toBe(true);
  });

  it('keeps decimals, versions and abbreviations exactly as written in a long paragraph', () => {
    const text = `${words(200)} uptime is 99.9% per the v2.1 policy, e.g. logs are kept. ${words(100)}.`;
    const out = splitPassages([{ kind: 'paragraph', text }]);
    expect(out.length).toBeGreaterThan(1);
    expect(out.map((p) => p.text).join(' ')).toContain('uptime is 99.9% per the v2.1 policy, e.g. logs');
  });

  it('keeps a leading ellipsis in a long paragraph', () => {
    const text = `...and so on. ${words(300)}.`;
    const out = splitPassages([{ kind: 'paragraph', text }]);
    expect(out[0]!.text.startsWith('...and so on.')).toBe(true);
  });

  it('cuts a single sentence longer than the limit at word boundaries', () => {
    const out = splitPassages([{ kind: 'paragraph', text: words(600) }]);
    for (const p of out) expect(wordCount(p.text)).toBeLessThanOrEqual(MAX_WORDS);
    expect(out.reduce((n, p) => n + wordCount(p.text), 0)).toBe(600);
  });

  it('ignores empty paragraphs', () => {
    expect(splitPassages([{ kind: 'paragraph', text: '   ' }])).toEqual([]);
  });
});
