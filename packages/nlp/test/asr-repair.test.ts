import { describe, it, expect } from 'vitest';
import { repair } from '../src/index.js';

const DICTIONARY = ['payment-svc', 'checkout-api', 'pgbouncer', 'kubernetes', 'ERR_5011'];

describe('repair', () => {
  it('corrects a near-miss against the dictionary', () => {
    expect(repair('payment svc is down', DICTIONARY)).toContain('payment-svc');
  });

  it('corrects a single-character transcription error', () => {
    expect(repair('pgbouncer is saturated', DICTIONARY)).toContain('pgbouncer');
    expect(repair('pgbounser is saturated', DICTIONARY)).toContain('pgbouncer');
  });

  it('leaves an exact match alone', () => {
    expect(repair('checkout-api returned ERR_5011', DICTIONARY)).toBe(
      'checkout-api returned ERR_5011',
    );
  });

  it('leaves ordinary words alone, even short ones', () => {
    // A repairer that reached for the nearest term would mangle prose.
    expect(repair('the site is down and slow', DICTIONARY)).toBe('the site is down and slow');
  });

  it('does not correct a word that is merely short', () => {
    expect(repair('a b c', DICTIONARY)).toBe('a b c');
  });

  it('is case-insensitive when matching but keeps the dictionary spelling', () => {
    expect(repair('PGBOUNCER died', DICTIONARY)).toContain('pgbouncer');
  });

  it('preserves surrounding punctuation', () => {
    expect(repair('is pgbounser, then?', DICTIONARY)).toBe('is pgbouncer, then?');
  });

  it('returns the text unchanged when the dictionary is empty', () => {
    expect(repair('pgbounser is saturated', [])).toBe('pgbounser is saturated');
  });
});
