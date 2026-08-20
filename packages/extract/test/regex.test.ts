import { describe, it, expect } from 'vitest';
import { extractEntities, canonicalise } from '../src/index.js';

function values(text: string, type: string): string[] {
  return extractEntities(text)
    .filter((e) => e.type === type)
    .map((e) => e.canonicalValue);
}

describe('extractEntities', () => {
  it('finds error codes in several shapes', () => {
    const text = 'saw ERR_5011 and SQLSTATE-53300, plus HTTP 503 from the pool';
    expect(values(text, 'ERROR_CODE')).toEqual(['ERR_5011', 'SQLSTATE-53300', 'HTTP-503']);
  });

  it('finds file paths but not bare sentences with slashes', () => {
    expect(values('crash in src/db/pool.ts after the deploy', 'FILE_PATH')).toEqual([
      'src/db/pool.ts',
    ]);
    expect(values('roll forward / roll back decision', 'FILE_PATH')).toEqual([]);
  });

  it('finds api endpoints', () => {
    expect(values('POST /api/checkout is timing out', 'API_ENDPOINT')).toEqual([
      'POST /api/checkout',
    ]);
  });

  it('finds hyphenated service names', () => {
    expect(values('payment-svc and checkout-api are degraded', 'SERVICE_NAME')).toEqual([
      'payment-svc',
      'checkout-api',
    ]);
  });

  it('finds semantic versions', () => {
    expect(values('rolled back to v2.14.3', 'VERSION')).toEqual(['2.14.3']);
  });

  it('records the character offsets of every mention', () => {
    const text = 'error ERR_5011 here';
    const [entity] = extractEntities(text);
    expect(text.slice(entity.start, entity.end)).toBe('ERR_5011');
  });

  it('does not emit the same canonical value twice for one type', () => {
    expect(values('ERR_5011 then err_5011 again', 'ERROR_CODE')).toEqual(['ERR_5011']);
  });

  it('returns nothing for prose with no technical content', () => {
    expect(extractEntities('we should probably take a look at this soon')).toEqual([]);
  });
});

describe('canonicalise', () => {
  it('upper-cases error codes so casing never splits a match', () => {
    expect(canonicalise('ERROR_CODE', 'err_5011')).toBe('ERR_5011');
  });

  it('lower-cases service names', () => {
    expect(canonicalise('SERVICE_NAME', 'Payment-SVC')).toBe('payment-svc');
  });

  it('strips a leading v from versions', () => {
    expect(canonicalise('VERSION', 'v2.14.3')).toBe('2.14.3');
  });

  it('normalises the verb of an endpoint to upper case', () => {
    expect(canonicalise('API_ENDPOINT', 'post /api/checkout')).toBe('POST /api/checkout');
  });
});
