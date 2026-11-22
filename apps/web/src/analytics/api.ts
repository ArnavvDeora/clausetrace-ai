import { apiFetch } from '../auth.js';

// Mirrors apps/api/src/analytics/compute.ts; the web cannot import from the api app.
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

export async function fetchTeamAnalytics(apiUrl: string, orgId: string, days: number): Promise<TeamAnalytics> {
  const res = await apiFetch(`${apiUrl}/api/analytics?orgId=${orgId}&days=${days}`);
  if (!res.ok) throw new Error(`fetch analytics failed: ${res.status}`);
  return (await res.json()) as TeamAnalytics;
}
