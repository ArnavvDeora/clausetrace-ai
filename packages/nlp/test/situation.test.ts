import { describe, it, expect } from 'vitest';
import {
  shouldQuery,
  situationText,
  SITUATION_WINDOW_MS,
  type LiveEntity,
  type TriggerInput,
} from '../src/index.js';

const entity = (type: LiveEntity['type'], canonicalValue: string): LiveEntity => ({
  type,
  canonicalValue,
  rawValue: canonicalValue,
  confidence: 0.9,
  mentions: [],
});

const input = (over: Partial<TriggerInput> = {}): TriggerInput => ({
  newEntities: [],
  msSinceLastQuery: 3000,
  msSinceLastTrigger: 5000,
  ...over,
});

describe('shouldQuery — material change', () => {
  it('fires on a single new error code', () => {
    expect(shouldQuery(input({ newEntities: [entity('ERROR_CODE', 'ERR_5011')] }))).toBe(true);
  });

  it('fires on a single new file path', () => {
    expect(shouldQuery(input({ newEntities: [entity('FILE_PATH', 'src/db/pool.ts')] }))).toBe(true);
  });

  it('fires on a single new api endpoint', () => {
    expect(shouldQuery(input({ newEntities: [entity('API_ENDPOINT', 'POST /api/pay')] }))).toBe(
      true,
    );
  });

  it('does not fire on one new service name alone', () => {
    // Service names recur constantly and carry low IDF (§4.4).
    expect(shouldQuery(input({ newEntities: [entity('SERVICE_NAME', 'payment-svc')] }))).toBe(
      false,
    );
  });

  it('fires on two new entities of any type', () => {
    expect(
      shouldQuery(
        input({
          newEntities: [entity('SERVICE_NAME', 'payment-svc'), entity('STACK_TRACE', 'a(b.java:1)')],
        }),
      ),
    ).toBe(true);
  });

  it('does not fire on no new entities', () => {
    expect(shouldQuery(input())).toBe(false);
  });
});

describe('shouldQuery — timing', () => {
  it('fires on the fifteen second ceiling even with nothing new', () => {
    expect(shouldQuery(input({ msSinceLastQuery: 15_000 }))).toBe(true);
  });

  it('does not fire before the ceiling with nothing new', () => {
    expect(shouldQuery(input({ msSinceLastQuery: 14_999 }))).toBe(false);
  });

  it('is debounced: a material change within two seconds of the last trigger waits', () => {
    expect(
      shouldQuery(
        input({ newEntities: [entity('ERROR_CODE', 'ERR_5011')], msSinceLastTrigger: 1999 }),
      ),
    ).toBe(false);
  });

  it('fires once the debounce window has passed', () => {
    expect(
      shouldQuery(
        input({ newEntities: [entity('ERROR_CODE', 'ERR_5011')], msSinceLastTrigger: 2000 }),
      ),
    ).toBe(true);
  });

  it('debounces the ceiling too, so a burst cannot queue two queries', () => {
    expect(shouldQuery(input({ msSinceLastQuery: 20_000, msSinceLastTrigger: 500 }))).toBe(false);
  });
});

describe('situationText', () => {
  const now = 1_000_000;
  const seg = (text: string, agoMs: number) => ({ text, tsMs: now - agoMs });

  it('includes recent transcript and the active entity values', () => {
    const text = situationText(
      [seg('checkout is returning errors', 5_000)],
      [entity('ERROR_CODE', 'ERR_5011')],
      now,
    );
    expect(text).toContain('checkout is returning errors');
    expect(text).toContain('ERR_5011');
  });

  it('drops transcript older than the window', () => {
    const text = situationText(
      [seg('ancient history', SITUATION_WINDOW_MS + 1), seg('recent trouble', 1_000)],
      [],
      now,
    );
    expect(text).not.toContain('ancient history');
    expect(text).toContain('recent trouble');
  });

  it('keeps transcript order so the summary reads as it was said', () => {
    const text = situationText([seg('first', 9_000), seg('second', 1_000)], [], now);
    expect(text.indexOf('first')).toBeLessThan(text.indexOf('second'));
  });

  it('works with entities and no recent transcript', () => {
    expect(situationText([], [entity('ERROR_CODE', 'ERR_5011')], now)).toContain('ERR_5011');
  });

  it('returns an empty string when there is nothing to say', () => {
    expect(situationText([], [], now)).toBe('');
  });
});
