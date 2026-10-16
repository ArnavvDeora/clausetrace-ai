import type { PlaybookId } from '@clausetrace/playbooks';
import type { MeetingNotes } from '@clausetrace/shared';
import type { MeetingMeta } from './store/meetingStore.js';

export interface StoredPostmortem {
  summary: string;
  symptoms: string;
  rootCause: string;
  resolution: string;
  timeline: Array<{ ts: string; text: string }>;
  actionItems: string[];
  affectedServices: string[];
  /** 'llm' | 'template_fallback'. Shown to the reader rather than inferred. */
  generatedBy: string;
  generatedAt: string;
}

async function expectOk(res: Response, what: string): Promise<void> {
  if (!res.ok) throw new Error(`${what} failed: ${res.status}`);
}

export async function fetchMeeting(apiUrl: string, id: string): Promise<MeetingMeta> {
  const res = await fetch(`${apiUrl}/api/meetings/${id}`);
  await expectOk(res, 'fetch meeting');
  return (await res.json()) as MeetingMeta;
}

export async function closeMeeting(apiUrl: string, id: string): Promise<{ mttrSeconds: number }> {
  const res = await fetch(`${apiUrl}/api/meetings/${id}/close`, { method: 'POST' });
  await expectOk(res, 'close meeting');
  const body = (await res.json()) as { mttrSeconds: number };
  return { mttrSeconds: body.mttrSeconds };
}

export async function setMeetingType(
  apiUrl: string,
  meetingId: string,
  type: PlaybookId,
): Promise<void> {
  const res = await fetch(`${apiUrl}/api/meetings/${meetingId}/type`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ type }),
  });
  await expectOk(res, 'set meeting type');
}

/** mm:ss under an hour, h:mm:ss beyond it. Clamped at zero against clock skew. */
export function elapsedLabel(fromIso: string, nowMs: number): string {
  const total = Math.max(0, Math.floor((nowMs - Date.parse(fromIso)) / 1000));
  const hours = Math.floor(total / 3600);
  const minutes = String(Math.floor((total % 3600) / 60)).padStart(2, '0');
  const seconds = String(total % 60).padStart(2, '0');
  return hours === 0 ? `${minutes}:${seconds}` : `${hours}:${minutes}:${seconds}`;
}

/** Null when the meeting has not been closed yet — which is not an error. */
/** What a meeting that is not an incident leaves behind (GET /api/meetings/:id/summary). */
export interface StoredSummary {
  playbook: PlaybookId;
  summary: string;
  notes: MeetingNotes;
  generatedBy: string;
  generatedAt: string;
}

export async function fetchSummary(apiUrl: string, id: string): Promise<StoredSummary | null> {
  const res = await fetch(`${apiUrl}/api/meetings/${id}/summary`);
  if (res.status === 404) return null;
  await expectOk(res, 'fetch summary');
  return (await res.json()) as StoredSummary;
}

export async function fetchPostmortem(
  apiUrl: string,
  id: string,
): Promise<StoredPostmortem | null> {
  const res = await fetch(`${apiUrl}/api/meetings/${id}/postmortem`);
  if (res.status === 404) return null;
  await expectOk(res, 'fetch post-mortem');
  return (await res.json()) as StoredPostmortem;
}
