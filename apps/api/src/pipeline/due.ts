/**
 * Turns a spoken deadline into a date (CT-05): "by Friday", "kal tak", "this week",
 * "Monday the 14th". Resolved here, in code, against the meeting's start date, because a
 * model doing calendar arithmetic is a model making dates up. Unresolvable → null; the
 * phrase is still kept for the card.
 */
const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
const MONTHS = [
  'january', 'february', 'march', 'april', 'may', 'june',
  'july', 'august', 'september', 'october', 'november', 'december',
];
const NUMBER_WORDS: Record<string, number> = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, ten: 10, fourteen: 14,
};

const iso = (d: Date): string => d.toISOString().slice(0, 10);
const addDays = (d: Date, n: number): Date => new Date(d.getTime() + n * 86_400_000);

/** The meeting's calendar day, at UTC midnight, so arithmetic never crosses a DST edge. */
/** Where the team is: MEETING_TZ, else India (the team's home). Deadlines are local days. */
export function meetingTimeZone(): string {
  const tz = process.env.MEETING_TZ;
  if (tz) {
    try {
      new Intl.DateTimeFormat('en-CA', { timeZone: tz });
      return tz;
    } catch {
      // An unknown zone falls back rather than breaking every due date.
    }
  }
  return 'Asia/Kolkata';
}

/** The calendar day (yyyy-mm-dd) an instant falls on in a time zone. */
export function localDay(instant: string, timeZone: string = meetingTimeZone()): string {
  const d = new Date(instant);
  if (Number.isNaN(d.getTime())) return instant.slice(0, 10);
  // en-CA formats as yyyy-mm-dd.
  return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
}

function dayOf(meetingDate: string, timeZone: string): Date {
  const day = /^\d{4}-\d{2}-\d{2}$/.test(meetingDate) ? meetingDate : localDay(meetingDate, timeZone);
  const d = new Date(`${day}T00:00:00.000Z`);
  return Number.isNaN(d.getTime()) ? new Date(new Date().toISOString().slice(0, 10)) : d;
}

/** The next given weekday on or after the meeting day. */
function nextWeekday(from: Date, weekday: number): Date {
  return addDays(from, (weekday - from.getUTCDay() + 7) % 7);
}

function monthIndex(word: string): number {
  const w = word.toLowerCase();
  return MONTHS.findIndex((m) => m === w || (w.length >= 3 && m.startsWith(w)));
}

/** A day of the month on or after the meeting day (this month, else next), or in a named month. */
function dayOfMonth(from: Date, day: number, month: number | null): Date | null {
  if (day < 1 || day > 31) return null;
  let y = from.getUTCFullYear();
  if (month !== null) {
    let d = new Date(Date.UTC(y, month, day));
    if (d.getTime() < from.getTime() - 60 * 86_400_000) d = new Date(Date.UTC(y + 1, month, day));
    return d.getUTCDate() === day ? d : null;
  }
  let m = from.getUTCMonth();
  let d = new Date(Date.UTC(y, m, day));
  if (d.getTime() < from.getTime()) {
    m += 1;
    if (m === 12) {
      m = 0;
      y += 1;
    }
    d = new Date(Date.UTC(y, m, day));
  }
  return d.getUTCDate() === day ? d : null;
}

export function resolveDue(
  phrase: string,
  meetingDate: string,
  timeZone: string = meetingTimeZone(),
): string | null {
  const from = dayOf(meetingDate, timeZone);
  const p = phrase.toLowerCase().replace(/[,.]/g, ' ').replace(/\s+/g, ' ').trim();

  if (/\b(today|tonight|end of (the )?day|eod|aaj)\b/.test(p)) return iso(from);
  if (/\b(day after tomorrow|parso)\b/.test(p)) return iso(addDays(from, 2));
  // Hinglish "kal tak" ("by kal") is forward-looking: by tomorrow.
  if (/\b(tomorrow|tmrw|kal)\b/.test(p)) return iso(addDays(from, 1));

  const inDays = /\bin (\d+|[a-z]+) (day|week)s?\b/.exec(p);
  if (inDays) {
    const n = Number(inDays[1]) || NUMBER_WORDS[inDays[1]!] || 0;
    if (n > 0) return iso(addDays(from, inDays[2] === 'week' ? n * 7 : n));
  }

  if (/\b(end of (the )?week|this week|eow)\b/.test(p)) {
    const friday = nextWeekday(from, 5);
    // Said at the weekend, "this week" has only Sunday left.
    const weekday = from.getUTCDay();
    return iso(weekday === 6 ? addDays(from, 1) : weekday === 0 ? from : friday);
  }
  if (/\bnext week\b/.test(p)) return iso(addDays(nextWeekday(addDays(from, 1), 1), 4));
  if (/\b(end of (the )?month|eom)\b/.test(p)) {
    return iso(new Date(Date.UTC(from.getUTCFullYear(), from.getUTCMonth() + 1, 0)));
  }

  // "14 December", "14th of December", "December 14", "Dec 14th".
  const dm = /\b(\d{1,2})(?:st|nd|rd|th)?(?: of)? ([a-z]{3,9})\b/.exec(p);
  if (dm && monthIndex(dm[2]!) >= 0) {
    const d = dayOfMonth(from, Number(dm[1]), monthIndex(dm[2]!));
    if (d) return iso(d);
  }
  const md = /\b([a-z]{3,9}) (\d{1,2})(?:st|nd|rd|th)?\b/.exec(p);
  if (md && monthIndex(md[1]!) >= 0) {
    const d = dayOfMonth(from, Number(md[2]), monthIndex(md[1]!));
    if (d) return iso(d);
  }
  // "the 14th" (with or without a weekday in front: the date is the more specific part).
  const th = /\b(?:the )?(\d{1,2})(st|nd|rd|th)\b/.exec(p);
  if (th) {
    const d = dayOfMonth(from, Number(th[1]), null);
    if (d) return iso(d);
  }

  const next = /\bnext (sunday|monday|tuesday|wednesday|thursday|friday|saturday)\b/.exec(p);
  if (next) return iso(nextWeekday(addDays(from, 1), WEEKDAYS.indexOf(next[1]!)));
  const weekday = /\b(sunday|monday|tuesday|wednesday|thursday|friday|saturday)\b/.exec(p);
  if (weekday) return iso(nextWeekday(from, WEEKDAYS.indexOf(weekday[1]!)));

  return null;
}
