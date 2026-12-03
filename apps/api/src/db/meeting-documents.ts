import type { Pool } from 'pg';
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
  const found = await pool.query(
    `select (select count(*)::int from meeting_documents where meeting_id = m.id) as n,
            exists (select 1 from meeting_documents where meeting_id = m.id and document_id = d.id) as already
       from meetings m join documents d on d.org_id = m.org_id
      where m.id = $1 and d.id = $2 and m.org_id = $3`,
    [a.meetingId, a.documentId, a.orgId],
  );
  const row = found.rows[0] as { n: number; already: boolean } | undefined;
  if (row === undefined) return 'not_found';
  if (row.already) return 'already';
  if (row.n >= MAX_ATTACHED) return 'too_many';
  await pool.query(
    `insert into meeting_documents (meeting_id, document_id, org_id, attached_by)
     values ($1, $2, $3, $4) on conflict do nothing`,
    [a.meetingId, a.documentId, a.orgId, a.attachedBy],
  );
  return 'attached';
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
       from meeting_documents md join documents d on d.id = md.document_id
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
