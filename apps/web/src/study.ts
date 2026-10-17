import { apiFetch } from './auth.js';
/**
 * The study's client half (§7.6). Events go to the api rather than being timed by
 * hand, so the primary measure comes out of the system and not out of somebody's
 * stopwatch.
 *
 * Every call is best-effort: a study session that fails to log must not break the
 * thing the participant is trying to use, because a broken session produces no data
 * either way and a broken product produces a confounded one.
 */
const params = new URLSearchParams(window.location.search);

export const STUDY_SESSION_ID = params.get('session');

export function logStudyEvent(
  apiUrl: string,
  kind: 'search_issued' | 'match_opened' | 'answer_given',
  payload: string | null,
): void {
  if (STUDY_SESSION_ID === null) return;

  void apiFetch(`${apiUrl}/api/study/sessions/${STUDY_SESSION_ID}/events`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ kind, payload }),
  }).catch(() => undefined);
}
