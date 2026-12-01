import { describe, it, expect } from 'vitest';
import { resolveDue } from '../../src/pipeline/due.js';

// Call 1 was held on Tuesday 1 December 2026.
const CALL1 = '2026-12-01T07:57:00.000Z';

describe('resolveDue', () => {
  const cases: Array<[string, string | null]> = [
    ['by Friday', '2026-12-04'],
    ['by tomorrow', '2026-12-02'],
    ['kal tak', '2026-12-02'],
    ['this week', '2026-12-04'],
    ['end of day', '2026-12-01'],
    ['next week', '2026-12-11'],
    ['Monday the 14th of December', '2026-12-14'],
    ['Monday the 14th', '2026-12-14'],
    ['14 December', '2026-12-14'],
    ['December 14th', '2026-12-14'],
    ['in two days', '2026-12-03'],
    ['next Monday', '2026-12-07'],
    ['end of month', '2026-12-31'],
    ['when we can', null],
    ['soon', null],
  ];
  for (const [phrase, expected] of cases) {
    it(`"${phrase}" → ${expected}`, () => {
      expect(resolveDue(phrase, CALL1)).toBe(expected);
    });
  }

  it('rolls "the 3rd" into next month once this month’s has passed', () => {
    expect(resolveDue('by the 3rd', '2026-12-20')).toBe('2027-01-03');
  });

  it('reads "by Friday" said on a Friday as that day', () => {
    expect(resolveDue('by Friday', '2026-12-04')).toBe('2026-12-04');
  });
});
