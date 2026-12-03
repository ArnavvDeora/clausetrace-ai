import { apiFetch } from './auth.js';
import type { PlaybookId } from '@clausetrace/playbooks';
import type { DocumentKind, MeetingNotes } from '@clausetrace/shared';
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
  const res = await apiFetch(`${apiUrl}/api/meetings/${id}`);
  await expectOk(res, 'fetch meeting');
  return (await res.json()) as MeetingMeta;
}

export async function closeMeeting(apiUrl: string, id: string): Promise<{ mttrSeconds: number }> {
  const res = await apiFetch(`${apiUrl}/api/meetings/${id}/close`, { method: 'POST' });
  await expectOk(res, 'close meeting');
  const body = (await res.json()) as { mttrSeconds: number };
  return { mttrSeconds: body.mttrSeconds };
}

export async function setMeetingType(
  apiUrl: string,
  meetingId: string,
  type: PlaybookId,
): Promise<void> {
  const res = await apiFetch(`${apiUrl}/api/meetings/${meetingId}/type`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ type }),
  });
  await expectOk(res, 'set meeting type');
}

/** h:mm:ss always, so the clock never changes width at the hour. Clamped at zero against clock skew. */
export function elapsedLabel(fromIso: string, nowMs: number): string {
  const total = Math.max(0, Math.floor((nowMs - Date.parse(fromIso)) / 1000));
  const hours = Math.floor(total / 3600);
  const minutes = String(Math.floor((total % 3600) / 60)).padStart(2, '0');
  const seconds = String(total % 60).padStart(2, '0');
  return `${hours}:${minutes}:${seconds}`;
}

/** Null when the meeting has not been closed yet — which is not an error. */
/** A source an answer rests on, by the number it was cited with. */
export interface Citation {
  n: number;
  docId: string;
  title: string;
  source: 'MINED_PUBLIC' | 'SYNTHETIC' | 'AUTHORED' | 'MEETING' | 'DECISION' | 'DOCUMENT';
  date: string;
  meetingId: string | null;
}

export interface Answer {
  answer: string;
  citations: Citation[];
  answeredBy: 'llm' | 'retrieval';
}

export async function askMemory(
  apiUrl: string,
  q: { orgId: string; question: string; meetingId: string },
): Promise<Answer> {
  const res = await apiFetch(`${apiUrl}/api/ask`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(q),
  });
  await expectOk(res, 'ask memory');
  return (await res.json()) as Answer;
}

export interface OpenActionItem {
  id: string;
  text: string;
  owner: string | null;
  meetingId: string;
  meetingTitle: string;
  createdAt: string;
}

export async function fetchOpenItems(apiUrl: string, orgId: string): Promise<OpenActionItem[]> {
  const res = await apiFetch(`${apiUrl}/api/action-items?orgId=${orgId}`);
  await expectOk(res, 'fetch open items');
  return (await res.json()) as OpenActionItem[];
}

/** Closed in this meeting: the record says where the promise was kept, not only that it was. */
export async function markItemDone(apiUrl: string, id: string, meetingId: string): Promise<void> {
  const res = await apiFetch(`${apiUrl}/api/action-items/${id}`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ status: 'done', meetingId }),
  });
  await expectOk(res, 'mark item done');
}

/** The whole agenda as lines; the api keeps the progress of lines that did not change. */
export async function setAgenda(apiUrl: string, meetingId: string, items: string[]): Promise<void> {
  const res = await apiFetch(`${apiUrl}/api/meetings/${meetingId}/agenda`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ items }),
  });
  await expectOk(res, 'set agenda');
}

/**
 * Sends ClauseTrace into a Meet, Teams or Zoom call. A refusal throws the api's error
 * code ("recall_not_configured"…), which the form turns into words.
 */
export async function startMeeting(
  apiUrl: string,
  input: { orgId: string; title: string; meetingUrl: string; agenda?: string[]; documentIds?: string[] },
): Promise<string> {
  const res = await apiFetch(`${apiUrl}/api/meetings`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(input),
  });
  const body = (await res.json().catch(() => ({}))) as { id?: string; error?: string; detail?: string };
  if (!res.ok || body.id === undefined) throw new Error(body.detail ?? body.error ?? `status ${res.status}`);
  return body.id;
}

export interface Integrations {
  github: boolean;
  zoom: boolean;
  meetAndTeams: boolean;
}

/** What this deployment can do; nothing, if it cannot say. */
export async function fetchIntegrations(apiUrl: string): Promise<Integrations> {
  const res = await apiFetch(`${apiUrl}/api/integrations`);
  if (!res.ok) return { github: false, zoom: false, meetAndTeams: false };
  return (await res.json()) as Integrations;
}

/** Files one action item; the room learns the issue number from the socket. */
export async function fileTicket(
  apiUrl: string,
  meetingId: string,
  item: { text: string; owner?: string | null; segmentIds: string[] },
): Promise<void> {
  const res = await apiFetch(`${apiUrl}/api/meetings/${meetingId}/tickets`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ text: item.text, owner: item.owner ?? null, segmentIds: item.segmentIds }),
  });
  await expectOk(res, 'file ticket');
}

export async function fileAllTickets(apiUrl: string, meetingId: string): Promise<void> {
  const res = await apiFetch(`${apiUrl}/api/meetings/${meetingId}/tickets/all`, { method: 'POST' });
  await expectOk(res, 'file all tickets');
}

export interface MeetingListItem {
  id: string;
  title: string;
  type: PlaybookId;
  createdAt: string;
  closedAt: string | null;
  summary: string | null;
  /** Absent from an api older than the counts. */
  decisions?: number;
  actionItems?: number;
  conflicts?: number;
  /** Who spoke, in first-spoke order, at most five. Absent from an older api. */
  speakers?: string[];
}

export async function fetchMeetings(apiUrl: string, orgId: string): Promise<MeetingListItem[]> {
  const res = await apiFetch(`${apiUrl}/api/meetings?orgId=${orgId}`);
  await expectOk(res, 'fetch meetings');
  return (await res.json()) as MeetingListItem[];
}

/** What a meeting that is not an incident leaves behind (GET /api/meetings/:id/summary). */
export interface StoredSummary {
  playbook: PlaybookId;
  summary: string;
  notes: MeetingNotes;
  generatedBy: string;
  generatedAt: string;
}

export async function fetchSummary(apiUrl: string, id: string): Promise<StoredSummary | null> {
  const res = await apiFetch(`${apiUrl}/api/meetings/${id}/summary`);
  if (res.status === 404) return null;
  await expectOk(res, 'fetch summary');
  return (await res.json()) as StoredSummary;
}

export async function fetchPostmortem(
  apiUrl: string,
  id: string,
): Promise<StoredPostmortem | null> {
  const res = await apiFetch(`${apiUrl}/api/meetings/${id}/postmortem`);
  if (res.status === 404) return null;
  await expectOk(res, 'fetch post-mortem');
  return (await res.json()) as StoredPostmortem;
}

export interface DocumentItem {
  id: string;
  filename: string;
  mime: string;
  bytes: number;
  pages: number | null;
  passages: number;
  uploadedAt: string;
  kind: DocumentKind;
  summary?: string | null;
  /** The opening of the first passage. Present in the list, absent right after an upload. */
  excerpt?: string | null;
}

export async function fetchDocuments(apiUrl: string, orgId: string): Promise<DocumentItem[]> {
  const res = await apiFetch(`${apiUrl}/api/documents?orgId=${orgId}`);
  await expectOk(res, 'fetch documents');
  return (await res.json()) as DocumentItem[];
}

/** The file is sent as the body, unchanged; the server says why when it refuses one. */
export async function uploadDocument(
  apiUrl: string,
  orgId: string,
  file: File,
  kind?: DocumentKind,
): Promise<{ document: DocumentItem; created: boolean }> {
  const res = await apiFetch(`${apiUrl}/api/documents?name=${encodeURIComponent(file.name)}&orgId=${orgId}${kind ? `&kind=${kind}` : ''}`, {
    method: 'POST',
    headers: { 'content-type': 'application/octet-stream' },
    body: file,
  });
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as { message?: string };
    throw new Error(body.message ?? `upload failed: ${res.status}`);
  }
  const { document } = (await res.json()) as { document: DocumentItem };
  return { document, created: res.status === 201 };
}

export async function setDocumentKind(apiUrl: string, orgId: string, id: string, kind: DocumentKind): Promise<DocumentItem> {
  const res = await apiFetch(`${apiUrl}/api/documents/${id}?orgId=${orgId}`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ kind }),
  });
  await expectOk(res, 'set document kind');
  return ((await res.json()) as { document: DocumentItem }).document;
}

export interface MeetingDocument {
  id: string;
  filename: string;
  kind: DocumentKind;
  summary: string | null;
  excerpt: string | null;
  uploadedAt: string;
  attachedAt: string;
  attachedBy: string | null;
}

export async function fetchMeetingDocuments(apiUrl: string, meetingId: string): Promise<MeetingDocument[]> {
  const res = await apiFetch(`${apiUrl}/api/meetings/${meetingId}/documents`);
  await expectOk(res, 'fetch meeting documents');
  return (await res.json()) as MeetingDocument[];
}

export async function attachDocument(apiUrl: string, meetingId: string, documentId: string): Promise<MeetingDocument[]> {
  const res = await apiFetch(`${apiUrl}/api/meetings/${meetingId}/documents`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ documentId }),
  });
  const body = (await res.json().catch(() => ({}))) as { documents?: MeetingDocument[]; message?: string; reason?: string; error?: string };
  if (!res.ok || body.documents === undefined) throw new Error(body.reason ?? body.message ?? body.error ?? `status ${res.status}`);
  return body.documents;
}

export async function detachDocument(apiUrl: string, meetingId: string, documentId: string): Promise<void> {
  const res = await apiFetch(`${apiUrl}/api/meetings/${meetingId}/documents/${documentId}`, { method: 'DELETE' });
  if (!res.ok) {
    // The server's own reason (a Viewer's 403, say), as attaching shows it.
    const body = (await res.json().catch(() => ({}))) as { message?: string; reason?: string };
    throw new Error(body.reason ?? body.message ?? 'Could not detach it.');
  }
}

export async function deleteDocument(apiUrl: string, orgId: string, id: string): Promise<void> {
  const res = await apiFetch(`${apiUrl}/api/documents/${id}?orgId=${orgId}`, { method: 'DELETE' });
  await expectOk(res, 'delete document');
}

export interface GlossaryTerm {
  id: string;
  term: string;
  soundsLike: string[];
  status: 'suggested' | 'accepted' | 'dismissed';
  source: 'document' | 'meeting' | 'manual';
  uses: number;
  updatedAt: string;
}

export interface Glossary {
  suggested: GlossaryTerm[];
  /** In the order they are sent; `sent: false` is past the keyterm cap. */
  accepted: Array<GlossaryTerm & { sent: boolean }>;
  cap: { terms: number; tokens: number };
}

async function glossaryWrite(res: Response): Promise<GlossaryTerm> {
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as { message?: string; reason?: string };
    throw new Error(body.message ?? body.reason ?? `glossary update failed: ${res.status}`);
  }
  return ((await res.json()) as { term: GlossaryTerm }).term;
}

export async function fetchGlossary(apiUrl: string, orgId: string): Promise<Glossary> {
  const res = await apiFetch(`${apiUrl}/api/glossary?orgId=${orgId}`);
  await expectOk(res, 'fetch glossary');
  return (await res.json()) as Glossary;
}

export async function addGlossaryTerm(apiUrl: string, orgId: string, input: { term: string; soundsLike: string[] }): Promise<GlossaryTerm> {
  return glossaryWrite(
    await apiFetch(`${apiUrl}/api/glossary?orgId=${orgId}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(input),
    }),
  );
}

export async function updateGlossaryTerm(
  apiUrl: string,
  orgId: string,
  id: string,
  patch: { term?: string; soundsLike?: string[]; status?: 'accepted' | 'dismissed' },
): Promise<GlossaryTerm> {
  return glossaryWrite(
    await apiFetch(`${apiUrl}/api/glossary/${id}?orgId=${orgId}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(patch),
    }),
  );
}

export type NodeType = 'person' | 'meeting' | 'decision' | 'action' | 'document' | 'topic';
export type EdgeType = 'spoke_in' | 'decided_in' | 'owns' | 'action_of' | 'mentions' | 'contradicts' | 'updates';
export interface GraphNode {
  id: string;
  type: NodeType;
  label: string;
  date?: string;
  meetingId?: string;
  documentId?: string;
  evidence: Array<{ label: string; text: string }>;
}
export interface GraphEdge { source: string; target: string; type: EdgeType; reason?: string }
export interface Graph { nodes: GraphNode[]; edges: GraphEdge[]; truncated: boolean }

export async function fetchGraph(
  apiUrl: string,
  orgId: string,
  opts: { days?: number; focus?: string } = {},
): Promise<Graph> {
  const q = new URLSearchParams({ orgId, days: String(opts.days ?? 90) });
  if (opts.focus) q.set('focus', opts.focus);
  const res = await apiFetch(`${apiUrl}/api/graph?${q.toString()}`);
  await expectOk(res, 'fetch graph');
  return (await res.json()) as Graph;
}
