import { describe, it, expect } from 'vitest';
import { localDay, meetingTimeZone, resolveDue } from '../../src/pipeline/due.js';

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

describe('due dates in the team’s time zone (M1)', () => {
  // 23:30 UTC on Tuesday 1 Dec is 05:00 on Wednesday 2 Dec in India.
  const LATE_UTC = '2026-12-01T23:30:00.000Z';

  it('resolves against the local day, India by default', () => {
    expect(localDay(LATE_UTC, 'Asia/Kolkata')).toBe('2026-12-02');
    expect(resolveDue('kal tak', LATE_UTC, 'Asia/Kolkata')).toBe('2026-12-03');
    expect(resolveDue('kal tak', LATE_UTC, 'UTC')).toBe('2026-12-02');
  });

  it('reads MEETING_TZ, and falls back to Asia/Kolkata for an unknown zone', () => {
    const before = process.env.MEETING_TZ;
    try {
      process.env.MEETING_TZ = 'America/New_York';
      expect(meetingTimeZone()).toBe('America/New_York');
      process.env.MEETING_TZ = 'Not/AZone';
      expect(meetingTimeZone()).toBe('Asia/Kolkata');
      delete process.env.MEETING_TZ;
      expect(meetingTimeZone()).toBe('Asia/Kolkata');
    } finally {
      if (before === undefined) delete process.env.MEETING_TZ;
      else process.env.MEETING_TZ = before;
    }
  });

  it('"this week" said on a Sunday is that Sunday, not next Friday', () => {
    expect(resolveDue('this week', '2026-12-06T06:00:00.000Z', 'Asia/Kolkata')).toBe('2026-12-06');
  });
});
