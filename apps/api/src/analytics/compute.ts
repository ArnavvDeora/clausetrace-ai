export interface WeekRow { weekStart: string; meetings: number; decisions: number; conflicts: number }
export interface SpeakerRow { speaker: string; words: number; share: number; meetings: number | null }
export interface MeetingStat {
  id: string; title: string; type: string; startedAt: string; minutes: number; speakers: number;
  decisions: number; actionItems: number; conflicts: number; topSpeakerShare: number | null;
}
export interface TeamAnalytics {
  days: number; from: string; to: string;
  totals: { meetings: number; minutes: number; decisions: number; conflicts: number;
            actionItems: { total: number; open: number; done: number; overdue: number } };
  completionRate: number | null;
  byWeek: WeekRow[];
  byType: Array<{ type: string; meetings: number }>;
  speakers: SpeakerRow[];
  topics: Array<{ type: string; value: string; meetings: number }>;
  meetings: MeetingStat[];
}
export interface MeetingAnalytics {
  meetingId: string; minutes: number;
  speakers: Array<{ speaker: string; words: number; share: number; lines: number }>;
  decisions: number; actionItems: { total: number; open: number; done: number }; conflicts: number;
  agenda: { total: number; pending: number; discussed: number; decided: number } | null;
}

export const TOP_SPEAKERS = 8;
export const MAX_MEETINGS = 50;

const DAY_MS = 86_400_000;

/** 1..365, default 30, rounded. */
export function clampDays(raw: unknown): number {
  const n = typeof raw === 'number' ? raw : typeof raw === 'string' ? Number(raw) : NaN;
  if (!Number.isFinite(n) || (typeof raw === 'string' && raw.trim() === '')) return 30;
  return Math.min(365, Math.max(1, Math.round(n)));
}

export function wholeMinutes(seconds: number | null): number {
  return seconds === null ? 0 : Math.max(0, Math.round(seconds / 60));
}

const toIso = (ms: number): string => new Date(ms).toISOString().slice(0, 10);

export function mondayOf(isoDate: string): string {
  const ms = Date.parse(`${isoDate}T00:00:00Z`);
  const sinceMonday = (new Date(ms).getUTCDay() + 6) % 7;
  return toIso(ms - sinceMonday * DAY_MS);
}

/** Every week from `from` to `to`, oldest first; weeks without rows are zeros. */
export function fillWeeks(rows: WeekRow[], from: string, to: string): WeekRow[] {
  const known = new Map(rows.map((r) => [r.weekStart, r]));
  const out: WeekRow[] = [];
  const last = Date.parse(`${mondayOf(to)}T00:00:00Z`);
  for (let ms = Date.parse(`${mondayOf(from)}T00:00:00Z`); ms <= last; ms += 7 * DAY_MS) {
    const weekStart = toIso(ms);
    out.push(known.get(weekStart) ?? { weekStart, meetings: 0, decisions: 0, conflicts: 0 });
  }
  return out;
}

export function topSpeakers(
  rows: Array<{ speaker: string; words: number; meetings: number }>,
  top: number = TOP_SPEAKERS,
): SpeakerRow[] {
  const sorted = [...rows].sort((a, b) => b.words - a.words || (a.speaker < b.speaker ? -1 : a.speaker > b.speaker ? 1 : 0));
  const total = sorted.reduce((sum, r) => sum + r.words, 0);
  const share = (words: number): number => (total === 0 ? 0 : words / total);
  const out: SpeakerRow[] = sorted
    .slice(0, top)
    .map((r) => ({ speaker: r.speaker, words: r.words, share: share(r.words), meetings: r.meetings }));
  if (sorted.length > top) {
    const words = sorted.slice(top).reduce((sum, r) => sum + r.words, 0);
    out.push({ speaker: 'Others', words, share: share(words), meetings: null });
  }
  return out;
}

export function completionRate(done: number, total: number): number | null {
  return total === 0 ? null : done / total;
}

export function byType(types: string[]): Array<{ type: string; meetings: number }> {
  const counts = new Map<string, number>();
  for (const t of types) counts.set(t, (counts.get(t) ?? 0) + 1);
  return [...counts]
    .map(([type, meetings]) => ({ type, meetings }))
    .sort((a, b) => b.meetings - a.meetings || (a.type < b.type ? -1 : a.type > b.type ? 1 : 0));
}
