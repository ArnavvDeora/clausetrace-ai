import { describe, it, expect } from 'vitest';
import { writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { loadKeyterms, keytermParams, mergeKeyterms, estimateTokens, MAX_KEYTERM_TOKENS } from '../src/transcribers/keyterms.js';

describe('loadKeyterms', () => {
  it('loads a term list from JSON', async () => {
    const p = join(tmpdir(), 'ct-keyterms.json');
    await writeFile(p, JSON.stringify(['kubectl', 'pgbouncer']));
    expect(await loadKeyterms(p)).toEqual(['kubectl', 'pgbouncer']);
    await rm(p, { force: true });
  });

  it('returns an empty list when the file is absent rather than throwing', async () => {
    expect(await loadKeyterms(join(tmpdir(), 'ct-does-not-exist.json'))).toEqual([]);
  });

  it('loads the committed default fixture', async () => {
    const terms = await loadKeyterms();
    expect(terms).toContain('kubectl');
    expect(terms.length).toBeGreaterThan(10);
  });
});

describe('keytermParams', () => {
  it('produces one keyterm pair per term', () => {
    expect(keytermParams(['kubectl', 'ERR_5011'])).toEqual(['keyterm=kubectl', 'keyterm=ERR_5011']);
  });

  it('url-encodes terms containing separators', () => {
    expect(keytermParams(['auth svc/v2'])).toEqual(['keyterm=auth%20svc%2Fv2']);
  });

  it('caps at 50 terms, well under the 100 Deepgram allows', () => {
    const many = Array.from({ length: 150 }, (_, i) => `term${i}`);
    expect(keytermParams(many)).toHaveLength(50);
  });

  it('returns an empty array for no terms', () => {
    expect(keytermParams([])).toEqual([]);
  });
});

describe('mergeKeyterms', () => {
  it('puts the team glossary first, dedupes, and caps at 50', () => {
    const base = Array.from({ length: 150 }, (_, i) => `term${i}`);
    const merged = mergeKeyterms(['Razorpay', 'term0', 'razorpay'], base);
    expect(merged.slice(0, 3)).toEqual(['Razorpay', 'term0', 'term1']);
    expect(merged).toHaveLength(50);
  });

  it('stays under the token budget (Deepgram refuses over 500 tokens) and drops sentences', () => {
    const long = Array.from({ length: 80 }, (_, i) => `checkout service latency budget ${i}`);
    const merged = mergeKeyterms(['Decide the release date for version two point four with everyone', ...long], []);
    const tokens = merged.reduce((n, t) => n + estimateTokens(t), 0);
    expect(tokens).toBeLessThanOrEqual(MAX_KEYTERM_TOKENS);
    expect(merged.length).toBeLessThan(50);
    expect(merged[0]).toBe('checkout service latency budget 0');
  });
});
