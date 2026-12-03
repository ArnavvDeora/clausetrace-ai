import type { Pool } from 'pg';
import { inTransaction } from './memory.js';
import { BRIEF_KIND_ORDER, type DocumentKind } from '@clausetrace/shared';

/** Enough for any meeting; the brief, the passage scan and the keyterm budget stay bounded. */
export const MAX_ATTACHED = 10;

export interface AttachedDocument {
  id: string;
  filename: string;
  kind: DocumentKind;
  summary: string | null;
  /** The opening of the first passage: what the brief cites until a summary exists. */
  excerpt: string | null;
  uploadedAt: string;
  attachedAt: string;
  attachedBy: string | null;
}

/**
 * Both the meeting and the document must be the caller's team's; the row's org_id is
 * the meeting's, so it cannot disagree with either.
 */
export async function attachDocument(
  pool: Pool,
  a: { orgId: string; meetingId: string; documentId: string; attachedBy: string | null },
): Promise<'attached' | 'already' | 'not_found' | 'too_many'> {
  // The meeting row lock serialises attaches to one meeting, so the count below cannot go stale.
  return inTransaction(pool, async (client) => {
    const locked = await client.query('select 1 from meetings where id = $1 and org_id = $2 for update', [a.meetingId, a.orgId]);
    if (locked.rowCount === 0) return 'not_found';
    const found = await client.query(
      `select (select count(*)::int from meeting_documents where meeting_id = $1) as n,
              exists (select 1 from meeting_documents where meeting_id = $1 and document_id = d.id) as already
         from documents d where d.id = $2 and d.org_id = $3`,
      [a.meetingId, a.documentId, a.orgId],
    );
    const row = found.rows[0] as { n: number; already: boolean } | undefined;
    if (row === undefined) return 'not_found';
    if (row.already) return 'already';
    if (row.n >= MAX_ATTACHED) return 'too_many';
    const ins = await client.query(
      `insert into meeting_documents (meeting_id, document_id, org_id, attached_by)
       values ($1, $2, $3, $4) on conflict do nothing`,
      [a.meetingId, a.documentId, a.orgId, a.attachedBy],
    );
    return (ins.rowCount ?? 0) > 0 ? 'attached' : 'already';
  });
}

export async function detachDocument(pool: Pool, orgId: string, meetingId: string, documentId: string): Promise<boolean> {
  const res = await pool.query(
    'delete from meeting_documents where meeting_id = $1 and document_id = $2 and org_id = $3',
    [meetingId, documentId, orgId],
  );
  return (res.rowCount ?? 0) > 0;
}

/** Incident and design first (spec §4), then the order they were attached. */
export async function attachedDocuments(pool: Pool, meetingId: string): Promise<AttachedDocument[]> {
  const { rows } = await pool.query(
    `select d.id, d.filename, d.kind, d.summary, d.uploaded_at, md.attached_at, md.attached_by,
            (select left(k.symptoms, 240) from knowledge_docs k
              where k.document_id = d.id
              order by split_part(k.source_url, '/', 4)::int limit 1) as excerpt
       from meeting_documents md join documents d on d.id = md.document_id and d.org_id = md.org_id
      where md.meeting_id = $1
      order by array_position($2::text[], d.kind::text), md.attached_at, d.filename`,
    [meetingId, [...BRIEF_KIND_ORDER]],
  );
  return rows.map((r) => ({
    id: r.id as string,
    filename: r.filename as string,
    kind: r.kind as DocumentKind,
    summary: (r.summary as string | null) ?? null,
    excerpt: (r.excerpt as string | null) ?? null,
    uploadedAt: new Date(r.uploaded_at as string).toISOString(),
    attachedAt: new Date(r.attached_at as string).toISOString(),
    attachedBy: (r.attached_by as string | null) ?? null,
  }));
}

export async function documentsInOrg(pool: Pool, orgId: string, ids: string[]): Promise<string[]> {
  if (ids.length === 0) return [];
  const { rows } = await pool.query('select id from documents where org_id = $1 and id = any($2::uuid[])', [orgId, ids]);
  const found = new Set(rows.map((r) => r.id as string));
  return ids.filter((id) => found.has(id));
}

export interface PassageCandidate {
  /** The passage's knowledge_docs id: what a citation points at. */
  passageId: string;
  documentId: string;
  filename: string;
  kind: DocumentKind;
  locator: string;
  text: string;
  /** Cosine similarity to the query. */
  score: number;
}

const vector = (e: Float32Array): string => `[${Array.from(e).join(',')}]`;

/** An exact scan of one meeting's attached passages: a handful of documents, so cheap. */
export async function nearestAttachedPassages(
  pool: Pool,
  meetingId: string,
  embedding: Float32Array,
  limit: number,
): Promise<PassageCandidate[]> {
  const { rows } = await pool.query(
    `select k.id, d.id as document_id, d.filename, d.kind, k.root_cause, k.symptoms,
            (1 - min(c.embedding <=> $2::vector))::float8 as score
       from meeting_documents md
       join documents d on d.id = md.document_id and d.org_id = md.org_id
       join knowledge_docs k on k.document_id = d.id
       join knowledge_chunks c on c.doc_id = k.id and c.kind = 'PASSAGE'
      where md.meeting_id = $1
      group by k.id, d.id
      order by min(c.embedding <=> $2::vector) + 0
      limit $3`,
    [meetingId, vector(embedding), limit],
  );
  return rows.map((r) => ({
    passageId: r.id as string,
    documentId: r.document_id as string,
    filename: r.filename as string,
    kind: r.kind as DocumentKind,
    locator: (r.root_cause as string | null) ?? '',
    text: (r.symptoms as string | null) ?? '',
    score: Number(r.score),
  }));
}
