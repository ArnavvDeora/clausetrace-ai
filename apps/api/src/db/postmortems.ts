import type { Pool } from 'pg';
import type { Postmortem } from '@clausetrace/nlp';
import type { EntityType } from '@clausetrace/extract';

export interface ClosureChunk {
  kind: 'SYMPTOMS' | 'ROOT_CAUSE' | 'RESOLUTION' | 'TIMELINE';
  text: string;
  embedding: Float32Array;
}

export interface ClosureWrite {
  incidentId: string;
  orgId: string;
  title: string;
  postmortem: Postmortem;
  generatedBy: 'llm' | 'template_fallback';
  chunks: ClosureChunk[];
  entities: Array<{ type: EntityType; canonicalValue: string }>;
}

/** Synthetic but honest: knowledge_docs.source_url is unique and drives upsert. */
export function incidentSourceUrl(incidentId: string): string {
  return `incident://${incidentId}`;
}

/**
 * One transaction. A closed incident is retrievable by the next one, or it is not
 * stored at all — the state worth preventing is a post-mortem that exists while being
 * unfindable, because nothing downstream would report it.
 *
 * Idempotent, because the job stream is at-least-once: a second delivery finds the
 * post-mortem already there and returns it.
 */
export async function writeClosure(
  pool: Pool,
  write: ClosureWrite,
): Promise<{ postmortemId: string; docId: string; alreadyWritten: boolean }> {
  const client = await pool.connect();

  try {
    await client.query('begin');

    const existing = await client.query(
      `select p.id as postmortem_id, d.id as doc_id
         from postmortems p
         left join knowledge_docs d on d.source_url = $2
        where p.incident_id = $1`,
      [write.incidentId, incidentSourceUrl(write.incidentId)],
    );
    const already = existing.rows[0];
    if (already !== undefined) {
      await client.query('commit');
      return {
        postmortemId: already.postmortem_id as string,
        docId: (already.doc_id ?? '') as string,
        alreadyWritten: true,
      };
    }

    const pm = await client.query(
      `insert into postmortems
         (incident_id, summary, symptoms, root_cause, resolution, timeline,
          action_items, affected_services, generated_by)
       values ($1,$2,$3,$4,$5,$6::jsonb,$7::jsonb,$8::jsonb,$9)
       returning id`,
      [
        write.incidentId,
        write.postmortem.summary,
        write.postmortem.symptoms,
        write.postmortem.rootCause,
        write.postmortem.resolution,
        JSON.stringify(write.postmortem.timeline),
        JSON.stringify(write.postmortem.actionItems),
        JSON.stringify(write.postmortem.affectedServices),
        write.generatedBy,
      ],
    );

    const doc = await client.query(
      `insert into knowledge_docs
         (org_id, source, title, symptoms, root_cause, resolution, timeline,
          affected_services, source_url, content_hash, incident_id)
       values ($1,'INCIDENT',$2,$3,$4,$5,$6::jsonb,$7::jsonb,$8,$9,$10)
       returning id`,
      [
        write.orgId,
        write.title,
        write.postmortem.symptoms,
        write.postmortem.rootCause,
        write.postmortem.resolution,
        JSON.stringify(write.postmortem.timeline),
        JSON.stringify(write.postmortem.affectedServices),
        incidentSourceUrl(write.incidentId),
        write.incidentId,
        write.incidentId,
      ],
    );
    const docId = doc.rows[0].id as string;

    for (const chunk of write.chunks) {
      await client.query(
        `insert into knowledge_chunks (doc_id, kind, text, embedding)
         values ($1,$2,$3,$4::vector)`,
        [docId, chunk.kind, chunk.text, `[${Array.from(chunk.embedding).join(',')}]`],
      );
    }

    for (const entity of write.entities) {
      await client.query(
        `insert into doc_entities (doc_id, type, canonical_value, idf) values ($1,$2,$3,0)
         on conflict (doc_id, type, canonical_value) do nothing`,
        [docId, entity.type, entity.canonicalValue],
      );
    }

    // Refreshed inside the transaction: the new document changes every term's document
    // frequency, and a half-updated IDF would mis-rank until the next write.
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

    await client.query('commit');
    return { postmortemId: pm.rows[0].id as string, docId, alreadyWritten: false };
  } catch (err) {
    await client.query('rollback').catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

export interface StoredPostmortem extends Postmortem {
  /** 'llm' | 'template_fallback' — shown to the reader, never inferred. */
  generatedBy: string;
  generatedAt: string;
}

export async function readPostmortem(
  pool: Pool,
  incidentId: string,
): Promise<StoredPostmortem | null> {
  const { rows } = await pool.query(
    `select summary, symptoms, root_cause, resolution, timeline, action_items,
            affected_services, generated_by, generated_at
       from postmortems where incident_id = $1`,
    [incidentId],
  );

  const row = rows[0];
  if (!row) return null;

  return {
    summary: row.summary,
    symptoms: row.symptoms,
    rootCause: row.root_cause,
    resolution: row.resolution,
    timeline: row.timeline,
    actionItems: row.action_items,
    affectedServices: row.affected_services,
    generatedBy: row.generated_by,
    generatedAt: new Date(row.generated_at).toISOString(),
  };
}
