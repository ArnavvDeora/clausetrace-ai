import { describe, it, expect } from 'vitest';
import { RegexEntityExtractor } from '../src/index.js';

const extractor = new RegexEntityExtractor();

describe('RegexEntityExtractor', () => {
  it('extracts an error code with its offsets', async () => {
    const [entity] = await extractor.extract([{ segmentId: 's-1', text: 'saw ERR_5011 today' }]);
    expect(entity?.type).toBe('ERROR_CODE');
    expect(entity?.canonicalValue).toBe('ERR_5011');
    expect(entity?.mentions).toEqual([{ segmentId: 's-1', charStart: 4, charEnd: 12 }]);
  });

  it('reports full confidence, because a regex match is not a guess', async () => {
    const [entity] = await extractor.extract([{ segmentId: 's-1', text: 'ERR_5011' }]);
    expect(entity?.confidence).toBe(1);
  });

  it('merges the same entity seen in two segments', async () => {
    const entities = await extractor.extract([
      { segmentId: 's-1', text: 'ERR_5011 again' },
      { segmentId: 's-2', text: 'still ERR_5011' },
    ]);
    expect(entities).toHaveLength(1);
    expect(entities[0]?.mentions).toHaveLength(2);
  });

  it('returns nothing for prose with no technical content', async () => {
    expect(await extractor.extract([{ segmentId: 's-1', text: 'we should look at this' }])).toEqual(
      [],
    );
  });

  it('declares itself degraded, because it is the fallback extractor', () => {
    // The pipeline reports pipeline:health from this flag, and the UI renders it.
    expect(extractor.degraded).toBe(true);
    expect(extractor.name).toBe('regex');
  });

  it('handles an empty batch', async () => {
    expect(await extractor.extract([])).toEqual([]);
  });
});
