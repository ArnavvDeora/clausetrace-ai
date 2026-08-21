import { describe, it, expect } from 'vitest';
import { normalise, type LiveEntity } from '../src/index.js';

const entity = (over: Partial<LiveEntity> = {}): LiveEntity => ({
  type: 'ERROR_CODE',
  canonicalValue: 'ERR_5011',
  rawValue: 'ERR_5011',
  confidence: 0.9,
  mentions: [{ segmentId: 's-1', charStart: 0, charEnd: 8 }],
  ...over,
});

describe('normalise', () => {
  it('merges two sightings of the same canonical value', () => {
    const merged = normalise([
      entity(),
      entity({ mentions: [{ segmentId: 's-2', charStart: 4, charEnd: 12 }] }),
    ]);
    expect(merged).toHaveLength(1);
    expect(merged[0]?.mentions).toHaveLength(2);
  });

  it('keeps the highest confidence seen', () => {
    const merged = normalise([entity({ confidence: 0.4 }), entity({ confidence: 0.95 })]);
    expect(merged[0]?.confidence).toBeCloseTo(0.95);
  });

  it('keeps entities of different types apart even with equal values', () => {
    const merged = normalise([
      entity({ type: 'ERROR_CODE', canonicalValue: 'payment-svc' }),
      entity({ type: 'SERVICE_NAME', canonicalValue: 'payment-svc' }),
    ]);
    expect(merged).toHaveLength(2);
  });

  it('does not duplicate an identical mention', () => {
    const merged = normalise([entity(), entity()]);
    expect(merged[0]?.mentions).toHaveLength(1);
  });

  it('sorts mentions by segment then offset, so highlighting is deterministic', () => {
    const merged = normalise([
      entity({
        mentions: [
          { segmentId: 's-2', charStart: 5, charEnd: 9 },
          { segmentId: 's-1', charStart: 9, charEnd: 13 },
          { segmentId: 's-1', charStart: 1, charEnd: 5 },
        ],
      }),
    ]);
    expect(merged[0]?.mentions).toEqual([
      { segmentId: 's-1', charStart: 1, charEnd: 5 },
      { segmentId: 's-1', charStart: 9, charEnd: 13 },
      { segmentId: 's-2', charStart: 5, charEnd: 9 },
    ]);
  });

  it('keeps the raw value of the highest-confidence sighting', () => {
    const merged = normalise([
      entity({ confidence: 0.3, rawValue: 'err_5011' }),
      entity({ confidence: 0.9, rawValue: 'ERR_5011' }),
    ]);
    expect(merged[0]?.rawValue).toBe('ERR_5011');
  });

  it('returns an empty list unchanged', () => {
    expect(normalise([])).toEqual([]);
  });
});
