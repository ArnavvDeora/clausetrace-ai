import { describe, it, expect, vi } from 'vitest';
import { withFallback, type EntityExtractor, type LiveEntity } from '../src/index.js';

const entity = (value: string): LiveEntity => ({
  type: 'ERROR_CODE',
  canonicalValue: value,
  rawValue: value,
  confidence: 0.9,
  mentions: [{ segmentId: 'seg-1', charStart: 0, charEnd: value.length }],
});

function extractor(name: string, behaviour: () => Promise<LiveEntity[]>): EntityExtractor {
  return { name, degraded: name === 'regex', extract: behaviour };
}

const segments = [{ segmentId: 'seg-1', text: 'ERR_5011' }];

describe('withFallback', () => {
  it('uses the primary while it works', async () => {
    const wrapped = withFallback({
      primary: extractor('groq', async () => [entity('ERR_5011')]),
      fallback: extractor('regex', async () => []),
    });

    expect((await wrapped.extract(segments))[0]?.canonicalValue).toBe('ERR_5011');
    expect(wrapped.degraded).toBe(false);
  });

  it('falls back for a batch the primary failed, rather than losing it', async () => {
    // The alternative is an empty entity list, which is indistinguishable from a
    // segment that genuinely contained nothing. Silence is the worst failure here.
    const wrapped = withFallback({
      primary: extractor('groq', async () => {
        throw new Error('502');
      }),
      fallback: extractor('regex', async () => [entity('ERR_5011')]),
    });

    expect((await wrapped.extract(segments))[0]?.canonicalValue).toBe('ERR_5011');
  });

  it('does not give up after one failure', async () => {
    let calls = 0;
    const wrapped = withFallback({
      primary: extractor('groq', async () => {
        calls += 1;
        if (calls === 1) throw new Error('502');
        return [entity('ERR_5011')];
      }),
      fallback: extractor('regex', async () => []),
    });

    await wrapped.extract(segments);
    await wrapped.extract(segments);

    expect(calls).toBe(2);
    expect(wrapped.degraded).toBe(false);
  });

  it('hands over permanently after three consecutive failures', async () => {
    // A provider that failed three times will fail the fourth. Flapping between
    // extractors mid-incident would extract the same phrase differently either side
    // of a retry, and the pill would flicker.
    let calls = 0;
    const wrapped = withFallback({
      primary: extractor('groq', async () => {
        calls += 1;
        throw new Error('502');
      }),
      fallback: extractor('regex', async () => [entity('ERR_5011')]),
    });

    for (let i = 0; i < 4; i += 1) await wrapped.extract(segments);

    expect(calls).toBe(3);
    expect(wrapped.degraded).toBe(true);
    expect(wrapped.name).toBe('regex');
  });

  it('counts consecutive failures, not total ones', async () => {
    let calls = 0;
    const wrapped = withFallback({
      primary: extractor('groq', async () => {
        calls += 1;
        // Fails, fails, succeeds, fails, fails — never three in a row.
        if (calls === 3) return [entity('ERR_5011')];
        if (calls >= 6) return [entity('ERR_5011')];
        throw new Error('502');
      }),
      fallback: extractor('regex', async () => []),
    });

    for (let i = 0; i < 6; i += 1) await wrapped.extract(segments);

    expect(wrapped.degraded).toBe(false);
  });

  it('announces the handover once, with the failure that caused it', async () => {
    const onFallback = vi.fn();
    const wrapped = withFallback({
      primary: extractor('groq', async () => {
        throw new Error('502 bad gateway');
      }),
      fallback: extractor('regex', async () => []),
      onFallback,
    });

    for (let i = 0; i < 5; i += 1) await wrapped.extract(segments);

    expect(onFallback).toHaveBeenCalledTimes(1);
    expect(String(onFallback.mock.calls[0]?.[0])).toContain('502');
  });

  it('respects a configured threshold', async () => {
    let calls = 0;
    const wrapped = withFallback({
      primary: extractor('groq', async () => {
        calls += 1;
        throw new Error('502');
      }),
      fallback: extractor('regex', async () => []),
      failuresBeforeFallback: 1,
    });

    await wrapped.extract(segments);
    await wrapped.extract(segments);

    expect(calls).toBe(1);
    expect(wrapped.degraded).toBe(true);
  });

  it('reports the fallback as degraded from the start when it already is', () => {
    const wrapped = withFallback({
      primary: extractor('regex', async () => []),
      fallback: extractor('regex', async () => []),
    });
    expect(wrapped.degraded).toBe(true);
  });
});
