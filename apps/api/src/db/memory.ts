import type { Pool, PoolClient } from 'pg';
import type { EntityType } from '@clausetrace/extract';
import type { PlaybookId } from '@clausetrace/playbooks';
import type { MeetingNotes } from '@clausetrace/shared';
import { meetingSourceUrl } from './postmortems.js';

export interface MemoryChunk {
  kind: 'SUMMARY' | 'DECISION';
  text: string;
  embedding: Float32Array;
}

const vector = (e: Float32Array): string => `[${Array.from(e).join(',')}]`;

/** Synthetic but stable: source_url is unique, which is what makes the write idempotent. */
export function decisionSourceUrl(meetingId: string, index: number): string {
  return `decision://${meetingId}/${index}`;
}

/**
 * Every new document changes every term's document frequency; refreshed inside the
 * writer's transaction so the entity arm never ranks on a half-updated IDF.
 */
export async function refreshIdf(client: PoolClient): Promise<void> {
  await client.query(
    `with totals as (select count(*)::real as n from knowledge_docs),
          freq as (
            select type, canonical_value, count(distinct doc_id)::real as df
              from doc_entities group by type, canonical_value
          )
     update doc_entities d
        set idf = ln(1 + totals.n / freq.df)
       from freq, totals
      where d.type = freq.type and d.canonical_value = freq.canonical_value`,
  );
}

export async function inTransaction<T>(pool: Pool, work: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('begin');
    const result = await work(client);
    await client.query('commit');
    return result;
  } catch (err) {
    await client.query('rollback').catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

export interface SummaryWrite {
  meetingId: string;
  orgId: string;
  title: string;
  playbook: PlaybookId;
  summary: string;
  notes: MeetingNotes;
  generatedBy: 'llm' | 'template_fallback';
  chunks: MemoryChunk[];
  entities: Array<{ type: EntityType; canonicalValue: string }>;
}

/** The summary and its memory land together or not at all, as a post-mortem does. */
export async function writeSummary(
  pool: Pool,
  w: SummaryWrite,
): Promise<{ alreadyWritten: boolean }> {
  return inTransaction(pool, async (client) => {
    const inserted = await client.query(
      `insert into meeting_summaries (meeting_id, playbook, summary, notes, generated_by)
       values ($1, $2, $3, $4::jsonb, $5)
       on conflict (meeting_id) do nothing
       returning meeting_id`,
      [w.meetingId, w.playbook, w.summary, JSON.stringify(w.notes), w.generatedBy],
    );
    if (inserted.rowCount === 0) return { alreadyWritten: true };

    const decisions = (w.notes.decisions ?? []).map((d) => d.text).join('; ');
    const doc = await client.query(
      `insert into knowledge_docs
         (org_id, source, title, symptoms, root_cause, resolution, source_url, content_hash, meeting_id)
       values ($1, 'MEETING', $2, $3, '', $4, $5, $6, $7)
       returning id`,
      [w.orgId, w.title, w.summary, decisions, meetingSourceUrl(w.meetingId), w.meetingId, w.meetingId],
    );
    const docId = doc.rows[0].id as string;
    for (const chunk of w.chunks) {
      await client.query(
        `insert into knowledge_chunks (doc_id, kind, text, embedding)
         values ($1, $2, $3, $4::vector)`,
        [docId, chunk.kind, chunk.text, vector(chunk.embedding)],
      );
    }
    for (const e of w.entities) {
      await client.query(
        `insert into doc_entities (doc_id, type, canonical_value, idf) values ($1, $2, $3, 0)
         on conflict (doc_id, type, canonical_value) do nothing`,
        [docId, e.type, e.canonicalValue],
      );
    }
    if (w.entities.length > 0) await refreshIdf(client);
    return { alreadyWritten: false };
  });
}

export interface StoredSummary {
  playbook: PlaybookId;
  summary: string;
  notes: MeetingNotes;
  generatedBy: string;
  generatedAt: string;
}

export async function readSummary(pool: Pool, meetingId: string): Promise<StoredSummary | null> {
  const { rows } = await pool.query(
    `select playbook, summary, notes, generated_by, generated_at
       from meeting_summaries where meeting_id = $1`,
    [meetingId],
  );
  const r = rows[0];
  if (!r) return null;
  return {
    playbook: r.playbook,
    summary: r.summary,
    notes: r.notes,
    generatedBy: r.generated_by,
    generatedAt: new Date(r.generated_at).toISOString(),
  };
}

/**
 * One memory per decision, so a later meeting is reminded of exactly what was decided
 * rather than of a whole meeting it would have to reread to find it.
 */
export async function writeDecisionDocs(
  pool: Pool,
  w: {
    meetingId: string;
    orgId: string;
    meetingTitle: string;
    decisions: Array<{ text: string; embedding: Float32Array }>;
  },
): Promise<number> {
  if (w.decisions.length === 0) return 0;
  return inTransaction(pool, async (client) => {
    let written = 0;
    for (const [index, d] of w.decisions.entries()) {
      const doc = await client.query(
        `insert into knowledge_docs
           (org_id, source, title, symptoms, root_cause, resolution, source_url, content_hash, meeting_id)
         values ($1, 'DECISION', $2, $3, '', $4, $5, $5, $6)
         on conflict (source_url) do nothing
         returning id`,
        [
          w.orgId,
          d.text.slice(0, 200),
          `Decided in "${w.meetingTitle}"`,
          d.text,
          decisionSourceUrl(w.meetingId, index),
          w.meetingId,
        ],
      );
      if (doc.rowCount === 0) continue;
      await client.query(
        `insert into knowledge_chunks (doc_id, kind, text, embedding)
         values ($1, 'DECISION', $2, $3::vector)`,
        [doc.rows[0].id, d.text, vector(d.embedding)],
      );
      written += 1;
    }
    return written;
  });
}
