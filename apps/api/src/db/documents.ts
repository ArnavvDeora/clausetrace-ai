import type { Pool } from 'pg';
import type { EntityType } from '@clausetrace/extract';
import type { DocumentKind } from '@clausetrace/shared';
import { inTransaction, refreshIdf } from './memory.js';
import type { Match } from '../retrieval/search.js';

export interface PassageWrite {
  text: string;
  locator: string;
  embedding: Float32Array;
  entities: Array<{ type: EntityType; canonicalValue: string }>;
}

export interface DocumentWrite {
  orgId: string;
  filename: string;
  mime: string;
  bytes: number;
  pages: number | null;
  contentHash: string;
  /** Set on first upload only; the same file again keeps the kind it has. */
  kind?: DocumentKind;
  passages: PassageWrite[];
}

export interface DocumentRow {
  id: string;
  filename: string;
  mime: string;
  bytes: number;
  pages: number | null;
  passages: number;
  uploadedAt: string;
  kind: DocumentKind;
  /** ≤ 120 words, made on first attach; null until then. */
  summary: string | null;
  /** The opening of the first passage, so a list can show what the file is about. List only. */
  excerpt?: string | null;
}

const vector = (e: Float32Array): string => `[${Array.from(e).join(',')}]`;

/** What a citation shows: the file, and where in it. */
export const passageTitle = (filename: string, locator: string): string =>
  locator ? `${filename} · ${locator}` : filename;

const COLUMNS = 'id, filename, mime, bytes, pages, passages, uploaded_at, kind, summary';

function toRow(r: Record<string, unknown>): DocumentRow {
  return {
    id: r.id as string,
    filename: r.filename as string,
    mime: r.mime as string,
    bytes: Number(r.bytes),
    pages: r.pages === null ? null : Number(r.pages),
    passages: Number(r.passages),
    uploadedAt: new Date(r.uploaded_at as string).toISOString(),
    kind: r.kind as DocumentKind,
    summary: (r.summary as string | null) ?? null,
  };
}

/** The document and all its passages land together or not at all. The same file twice is one document. */
export async function storeDocument(
  pool: Pool,
  w: DocumentWrite,
): Promise<{ document: DocumentRow; created: boolean }> {
  return inTransaction(pool, async (client) => {
    const inserted = await client.query(
      `insert into documents (org_id, filename, mime, bytes, pages, passages, content_hash, kind)
       values ($1, $2, $3, $4, $5, $6, $7, $8)
       on conflict (org_id, content_hash) do nothing
       returning ${COLUMNS}`,
      [w.orgId, w.filename, w.mime, w.bytes, w.pages, w.passages.length, w.contentHash, w.kind ?? 'other'],
    );
    if (inserted.rowCount === 0) {
      const existing = await client.query(
        `select ${COLUMNS} from documents where org_id = $1 and content_hash = $2`,
        [w.orgId, w.contentHash],
      );
      return { document: toRow(existing.rows[0]), created: false };
    }
    const document = toRow(inserted.rows[0]);

    let anyEntities = false;
    for (const [i, p] of w.passages.entries()) {
      const doc = await client.query(
        `insert into knowledge_docs
           (org_id, source, title, symptoms, root_cause, resolution, source_url, content_hash, document_id)
         values ($1, 'DOCUMENT', $2, $3, $4, '', $5, $6, $7)
         returning id`,
        [
          w.orgId,
          passageTitle(w.filename, p.locator),
          p.text,
          p.locator,
          `document://${document.id}/${i}`,
          `${w.contentHash}:${i}`,
          document.id,
        ],
      );
      const docId = doc.rows[0].id as string;
      await client.query(
        `insert into knowledge_chunks (doc_id, kind, text, embedding) values ($1, 'PASSAGE', $2, $3::vector)`,
        [docId, p.text, vector(p.embedding)],
      );
      for (const e of p.entities) {
        anyEntities = true;
        await client.query(
          `insert into doc_entities (doc_id, type, canonical_value, idf) values ($1, $2, $3, 0)
           on conflict (doc_id, type, canonical_value) do nothing`,
          [docId, e.type, e.canonicalValue],
        );
      }
    }
    if (anyEntities) await refreshIdf(client);
    return { document, created: true };
  });
}

export async function listDocuments(pool: Pool, orgId: string): Promise<DocumentRow[]> {
  const { rows } = await pool.query(
    `select ${COLUMNS},
            (select left(k.symptoms, 240) from knowledge_docs k
              where k.document_id = documents.id
              order by split_part(k.source_url, '/', 4)::int
              limit 1) as excerpt
       from documents where org_id = $1 order by uploaded_at desc`,
    [orgId],
  );
  return rows.map((r) => ({ ...toRow(r), excerpt: (r.excerpt as string | null) ?? null }));
}

/** Another team's id is "not there", the same as a wrong id. */
export async function deleteDocument(pool: Pool, orgId: string, id: string): Promise<boolean> {
  const res = await pool.query('delete from documents where id = $1 and org_id = $2', [id, orgId]);
  return (res.rowCount ?? 0) > 0;
}

/** Another team's id is "not there", as for delete. */
export async function setDocumentKind(pool: Pool, orgId: string, id: string, kind: DocumentKind): Promise<DocumentRow | null> {
  const { rows } = await pool.query(
    `update documents set kind = $3 where id = $1 and org_id = $2 returning ${COLUMNS}`,
    [id, orgId, kind],
  );
  return rows[0] ? toRow(rows[0]) : null;
}

export async function readDocument(pool: Pool, id: string): Promise<DocumentRow | null> {
  const { rows } = await pool.query(`select ${COLUMNS} from documents where id = $1`, [id]);
  return rows[0] ? toRow(rows[0]) : null;
}

/** First writer wins: a summary, once made, is the document's. */
export async function saveSummaryIfMissing(pool: Pool, documentId: string, summary: string): Promise<boolean> {
  if (summary.trim() === '') return false;
  const res = await pool.query('update documents set summary = $2 where id = $1 and summary is null', [documentId, summary]);
  return (res.rowCount ?? 0) > 0;
}

export async function documentPassages(
  pool: Pool,
  documentId: string,
  limit: number,
): Promise<Array<{ docId: string; locator: string; text: string }>> {
  const { rows } = await pool.query(
    `select id, root_cause, symptoms from knowledge_docs
      where document_id = $1
      order by split_part(source_url, '/', 4)::int
      limit $2`,
    [documentId, limit],
  );
  return rows.map((r) => ({ docId: r.id as string, locator: r.root_cause as string, text: r.symptoms as string }));
}

/**
 * The team's passages nearest to a text, with their real cosine as the score.
 *
 * Not the semantic arm: with the HNSW index, pgvector filters after taking about forty
 * candidates from the whole table, and a team's few passages lose to the public corpus.
 * "+ 0" keeps the planner off that index, so this is an exact scan, which is cheap
 * because one team has few passages.
 *
 * With a meeting, passages of the documents attached to it come first, then the rest
 * (spec §4). The floor is applied here, before the limit, so a weak attached passage
 * never takes the place of a strong one. Without options the order is exactly as before.
 */
export async function nearestPassages(
  pool: Pool,
  orgId: string,
  embedding: Float32Array,
  limit: number,
  opts: { meetingId?: string; minSimilarity?: number } = {},
): Promise<Match[]> {
  const { rows } = await pool.query(
    `select d.id, d.title, d.resolution, d.root_cause, d.symptoms, d.source_url, d.meeting_id, d.created_at,
            doc.kind, (md.document_id is not null) as attached,
            (1 - min(c.embedding <=> $2::vector))::float8 as score
       from knowledge_chunks c
       join knowledge_docs d on d.id = c.doc_id
       left join documents doc on doc.id = d.document_id
       left join meeting_documents md on md.document_id = d.document_id and md.meeting_id = $4::uuid
      where d.org_id = $1 and d.source = 'DOCUMENT' and c.kind = 'PASSAGE'
      group by d.id, doc.kind, md.document_id
     having (1 - min(c.embedding <=> $2::vector)) >= $5
      order by (md.document_id is null), min(c.embedding <=> $2::vector) + 0
      limit $3`,
    [orgId, vector(embedding), limit, opts.meetingId ?? null, opts.minSimilarity ?? -1],
  );
  return rows.map((r) => {
    const score = Number(r.score);
    return {
      docId: r.id as string,
      title: r.title as string,
      resolution: (r.resolution as string | null) ?? '',
      rootCause: (r.root_cause as string | null) ?? '',
      context: (r.symptoms as string | null) ?? '',
      source: 'DOCUMENT' as const,
      sourceUrl: (r.source_url as string | null) ?? null,
      meetingId: (r.meeting_id as string | null) ?? null,
      createdAt: new Date(r.created_at as string).toISOString(),
      score,
      signals: { entity: null, lexical: null, semantic: score },
      documentKind: (r.kind as DocumentKind | null) ?? null,
    };
  });
}
