import type { Task, TaskStatus } from '@clausetrace/shared';
import { apiFetch } from './auth.js';
import { ApiError } from './accountsApi.js';

const JSON_HEADERS = { 'content-type': 'application/json' };

/** The api's own words when it gives them (a 403's reason). */
async function read<T>(res: Response): Promise<T> {
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as { reason?: string; error?: string };
    throw new ApiError(body.reason ?? body.error ?? `Request failed (${res.status})`, res.status);
  }
  return res.status === 204 ? (undefined as T) : ((await res.json()) as T);
}

const withOrg = (path: string, orgId?: string): string =>
  orgId ? `${path}${path.includes('?') ? '&' : '?'}orgId=${encodeURIComponent(orgId)}` : path;

export async function fetchTasks(
  apiUrl: string,
  q: { orgId?: string; assignee?: string; status?: TaskStatus; meeting?: string } = {},
): Promise<Task[]> {
  const params = new URLSearchParams();
  for (const [k, v] of Object.entries(q)) if (v) params.set(k, v);
  const qs = params.toString();
  return read(await apiFetch(`${apiUrl}/api/tasks${qs ? `?${qs}` : ''}`));
}

export async function createTaskApi(
  apiUrl: string,
  body: { title: string; assigneeUserId?: string | null; dueDate?: string | null; meetingId?: string | null; orgId?: string },
): Promise<Task> {
  return read(await apiFetch(`${apiUrl}/api/tasks`, { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify(body) }));
}

export async function patchTask(
  apiUrl: string,
  id: string,
  patch: { title?: string; assigneeUserId?: string | null; dueDate?: string | null; status?: TaskStatus },
  orgId?: string,
): Promise<Task> {
  return read(await apiFetch(withOrg(`${apiUrl}/api/tasks/${id}`, orgId), { method: 'PATCH', headers: JSON_HEADERS, body: JSON.stringify(patch) }));
}

export async function deleteTaskApi(apiUrl: string, id: string, orgId?: string): Promise<void> {
  return read(await apiFetch(withOrg(`${apiUrl}/api/tasks/${id}`, orgId), { method: 'DELETE' }));
}
