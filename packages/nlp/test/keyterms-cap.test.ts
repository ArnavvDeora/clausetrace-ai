import { describe, it, expect } from 'vitest';
import { capKeyterms, estimateTokens, MAX_KEYTERM_TOKENS, MAX_TERMS } from '../src/index.js';

describe('capKeyterms (shared by the api and the worker)', () => {
  it('keeps order, dedupes case-insensitively, and stops at 50 terms', () => {
    const terms = ['Razorpay', 'razorpay', ...Array.from({ length: 80 }, (_, i) => `t${i}`)];
    const out = capKeyterms(terms);
    expect(out[0]).toBe('Razorpay');
    expect(out).toHaveLength(MAX_TERMS);
    expect(out).not.toContain('razorpay');
  });

  it('never spends more than 300 tokens', () => {
    const long = Array.from({ length: 50 }, (_, i) => `a-rather-long-keyterm-${i}-xxxxxxxxx`);
    const out = capKeyterms(long);
    expect(out.length).toBeGreaterThan(0);
    expect(out.reduce((n, t) => n + estimateTokens(t), 0)).toBeLessThanOrEqual(MAX_KEYTERM_TOKENS);
  });
});
