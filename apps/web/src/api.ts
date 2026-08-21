import type { IncidentMeta } from './store/incidentStore.js';

async function expectOk(res: Response, what: string): Promise<void> {
  if (!res.ok) throw new Error(`${what} failed: ${res.status}`);
}

export async function fetchIncident(apiUrl: string, id: string): Promise<IncidentMeta> {
  const res = await fetch(`${apiUrl}/api/incidents/${id}`);
  await expectOk(res, 'fetch incident');
  return (await res.json()) as IncidentMeta;
}

export async function closeIncident(apiUrl: string, id: string): Promise<{ mttrSeconds: number }> {
  const res = await fetch(`${apiUrl}/api/incidents/${id}/close`, { method: 'POST' });
  await expectOk(res, 'close incident');
  const body = (await res.json()) as { mttrSeconds: number };
  return { mttrSeconds: body.mttrSeconds };
}

/** mm:ss under an hour, h:mm:ss beyond it. Clamped at zero against clock skew. */
export function elapsedLabel(fromIso: string, nowMs: number): string {
  const total = Math.max(0, Math.floor((nowMs - Date.parse(fromIso)) / 1000));
  const hours = Math.floor(total / 3600);
  const minutes = String(Math.floor((total % 3600) / 60)).padStart(2, '0');
  const seconds = String(total % 60).padStart(2, '0');
  return hours === 0 ? `${minutes}:${seconds}` : `${hours}:${minutes}:${seconds}`;
}
