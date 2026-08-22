import { describe, it, expect } from 'vitest';
import { tokenise, wordErrorRate, technicalTermRecall, summariseAsr } from '../src/index.js';

describe('tokenise', () => {
  it('lowercases and splits on whitespace', () => {
    expect(tokenise('Checkout Is Down')).toEqual(['checkout', 'is', 'down']);
  });

  it('drops sentence punctuation, which no transcriber agrees on', () => {
    expect(tokenise('okay, checkout is down.')).toEqual(['okay', 'checkout', 'is', 'down']);
  });

  it('keeps the punctuation inside an identifier', () => {
    // `db/pool.ts` and `ERR_5011` are single tokens. Splitting them would make every
    // technical term a handful of fragments and the recall figure meaningless.
    expect(tokenise('changed db/pool.ts and saw ERR_5011')).toEqual([
      'changed',
      'db/pool.ts',
      'and',
      'saw',
      'err_5011',
    ]);
  });

  it('is empty for empty input', () => {
    expect(tokenise('   ')).toEqual([]);
  });
});

describe('wordErrorRate', () => {
  it('is zero for a perfect transcription', () => {
    expect(wordErrorRate('checkout is down', 'checkout is down')).toBe(0);
  });

  it('counts a substitution', () => {
    expect(wordErrorRate('checkout is down', 'checkout is up')).toBeCloseTo(1 / 3, 5);
  });

  it('counts a deletion', () => {
    expect(wordErrorRate('checkout is down', 'checkout down')).toBeCloseTo(1 / 3, 5);
  });

  it('counts an insertion', () => {
    expect(wordErrorRate('checkout is down', 'checkout is really down')).toBeCloseTo(1 / 3, 5);
  });

  it('is one when nothing was transcribed', () => {
    expect(wordErrorRate('checkout is down', '')).toBe(1);
  });

  it('can exceed one, because insertions are unbounded', () => {
    // A hallucinating transcriber is worse than a silent one, and a metric capped at
    // one would rank them the same.
    expect(wordErrorRate('down', 'the system appears to be down right now')).toBeGreaterThan(1);
  });

  it('is zero when there was nothing to say and nothing was said', () => {
    expect(wordErrorRate('', '')).toBe(0);
  });

  it('ignores case and punctuation', () => {
    expect(wordErrorRate('Checkout is down.', 'checkout is down')).toBe(0);
  });
});

describe('technicalTermRecall', () => {
  it('is one when every term survived', () => {
    const result = technicalTermRecall('payment-svc threw ERR_5011', 'payment-svc threw ERR_5011');
    expect(result.recall).toBe(1);
  });

  it('is a half when one of two survived', () => {
    // This is the figure that matters: a transcript that loses the error code has
    // lost the thing retrieval keys on, whatever its overall WER looks like.
    const result = technicalTermRecall(
      'payment-svc threw ERR_5011',
      'payment service threw ERR_5011',
    );
    expect(result.recall).toBe(0.5);
  });

  it('names the terms that were lost, because the point is which ones', () => {
    const result = technicalTermRecall('payment-svc threw ERR_5011', 'the service threw an error');
    expect(result.missed.sort()).toEqual(['ERR_5011', 'payment-svc']);
  });

  it('finds a term wherever it appears, not only where it was said', () => {
    expect(technicalTermRecall('saw ERR_5011', 'ERR_5011 was in the logs').recall).toBe(1);
  });

  it('is case sensitive, because ERR_5011 and err_5011 are different tokens', () => {
    expect(technicalTermRecall('saw ERR_5011', 'saw err_5011').recall).toBe(0);
  });

  it('reports one, not NaN, when the reference had no technical terms at all', () => {
    // Nothing to lose is not a failure to preserve anything.
    expect(technicalTermRecall('can everyone hear me', 'can everyone hear me').recall).toBe(1);
    expect(technicalTermRecall('can everyone hear me', '').total).toBe(0);
  });
});

describe('summariseAsr', () => {
  it('averages word error rate across clips', () => {
    const summary = summariseAsr([
      { reference: 'checkout is down', hypothesis: 'checkout is down' },
      { reference: 'checkout is down', hypothesis: 'checkout is up' },
    ]);
    expect(summary.wer).toBeCloseTo(1 / 6, 5);
  });

  it('pools technical terms rather than averaging per-clip recalls', () => {
    // A clip with one term and a clip with nine should not weigh the same: pooling
    // asks "of every term spoken, how many survived", which is the actual question.
    const summary = summariseAsr([
      { reference: 'ERR_5011', hypothesis: 'ERR_5011' },
      { reference: 'ERR_5012 ERR_5013 ERR_5014', hypothesis: 'nothing at all' },
    ]);
    expect(summary.termRecall).toBeCloseTo(0.25, 5);
  });

  it('counts the clips it scored', () => {
    expect(summariseAsr([{ reference: 'a', hypothesis: 'a' }]).clips).toBe(1);
  });

  it('reports zeroes rather than NaN for an empty run', () => {
    expect(summariseAsr([])).toEqual({ wer: 0, termRecall: 0, clips: 0, missed: [] });
  });

  it('collects every lost term, so the report can name them', () => {
    const summary = summariseAsr([
      { reference: 'payment-svc down', hypothesis: 'the service is down' },
    ]);
    expect(summary.missed).toContain('payment-svc');
  });
});
