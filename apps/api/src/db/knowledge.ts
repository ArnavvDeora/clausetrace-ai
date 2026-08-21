import type { Pool } from 'pg';
import { extractEntities, type EntityType } from '@clausetrace/extract';

export type ChunkKind = 'SYMPTOMS' | 'ROOT_CAUSE' | 'RESOLUTION' | 'TIMELINE';

export interface KnowledgeDocInput {
  source: 'MINED_PUBLIC' | 'SYNTHETIC' | 'AUTHORED' | 'INCIDENT';
  title: string;
  symptoms: string;
  rootCause: string;
  resolution: string;
  timeline?: Array<{ ts: string; text: string }>;
  affectedServices?: string[];
  sourceUrl: string;
  contentHash: string;
  orgId?: string | null;
  incidentId?: string | null;
}

export interface ChunkInput {
  kind: ChunkKind;
  text: string;
  embedding: Float32Array;
}

/**
 * Sections become chunks. Retrieval matches SYMPTOMS and ROOT_CAUSE and returns the
 * document's resolution — embedding a whole post-mortem blurs the description of the
 * problem into the description of the fix.
 */
export function chunkTexts(doc: KnowledgeDocInput): Array<{ kind: ChunkKind; text: string }> {
  const chunks: Array<{ kind: ChunkKind; text: string }> = [
    { kind: 'SYMPTOMS', text: doc.symptoms },
    { kind: 'ROOT_CAUSE', text: doc.rootCause },
    { kind: 'RESOLUTION', text: doc.resolution },
  ];
  if (doc.timeline !== undefined && doc.timeline.length > 0) {
    chunks.push({ kind: 'TIMELINE', text: doc.timeline.map((t) => `${t.ts} ${t.text}`).join('\n') });
  }
  return chunks;
}

export async function upsertKnowledgeDoc(
  pool: Pool,
  doc: KnowledgeDocInput,
): Promise<{ id: string; changed: boolean }> {
  const { rows } = await pool.query(
    `insert into knowledge_docs
       (org_id, source, title, symptoms, root_cause, resolution, timeline,
        affected_services, source_url, content_hash, incident_id)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
     on conflict (source_url) do update set
       title = excluded.title,
       symptoms = excluded.symptoms,
       root_cause = excluded.root_cause,
       resolution = excluded.resolution,
       timeline = excluded.timeline,
       affected_services = excluded.affected_services,
       content_hash = excluded.content_hash
     where knowledge_docs.content_hash is distinct from excluded.content_hash
     returning id`,
    [
      doc.orgId ?? null,
      doc.source,
      doc.title,
      doc.symptoms,
      doc.rootCause,
      doc.resolution,
      doc.timeline === undefined ? null : JSON.stringify(doc.timeline),
      doc.affectedServices === undefined ? null : JSON.stringify(doc.affectedServices),
      doc.sourceUrl,
      doc.contentHash,
      doc.incidentId ?? null,
    ],
  );

  // The `where` on the conflict clause suppresses the update when nothing changed,
  // which also suppresses `returning` — so no row here means "already current".
  const inserted = rows[0];
  if (inserted !== undefined) return { id: inserted.id as string, changed: true };

  const existing = await pool.query('select id from knowledge_docs where source_url = $1', [
    doc.sourceUrl,
  ]);
  return { id: existing.rows[0].id as string, changed: false };
}

export async function replaceChunks(
  pool: Pool,
  docId: string,
  chunks: ChunkInput[],
): Promise<void> {
  await pool.query('delete from knowledge_chunks where doc_id = $1', [docId]);
  for (const chunk of chunks) {
    await pool.query(
      `insert into knowledge_chunks (doc_id, kind, text, embedding) values ($1,$2,$3,$4::vector)`,
      [docId, chunk.kind, chunk.text, `[${Array.from(chunk.embedding).join(',')}]`],
    );
  }
}

export interface MinedEntity {
  type: EntityType;
  canonicalValue: string;
}

/**
 * Identifiers come from two places and both matter. `text` is the document's own
 * prose, and `mined` is what the miner found in the original article — summarising
 * strips error codes and paths, so without the mined set the exact-overlap arm has
 * almost nothing to match on. IDF is filled by refreshIdf, which needs every
 * document present before it can count anything.
 */
/**
 * A corpus document is mined once and read many times, so one mined under a looser
 * extraction rule still carries whatever that rule accepted. Re-deriving each stored
 * identifier from its own value is a cheap way to let a tightened rule clean the
 * corpus at seed time, rather than waiting on a re-mine that costs provider quota.
 *
 * An identifier that no longer extracts from itself, or extracts as a different type,
 * is no longer an identifier.
 */
function validate(mined: MinedEntity[]): MinedEntity[] {
  return mined.filter((entity) =>
    extractEntities(entity.canonicalValue).some(
      (found) => found.type === entity.type && found.canonicalValue === entity.canonicalValue,
    ),
  );
}

export async function replaceDocEntities(
  pool: Pool,
  docId: string,
  text: string,
  mined: MinedEntity[] = [],
): Promise<void> {
  await pool.query('delete from doc_entities where doc_id = $1', [docId]);

  const merged = new Map<string, MinedEntity>();
  for (const entity of validate(mined)) {
    merged.set(`${entity.type}:${entity.canonicalValue}`, entity);
  }
  for (const entity of extractEntities(text)) {
    merged.set(`${entity.type}:${entity.canonicalValue}`, {
      type: entity.type,
      canonicalValue: entity.canonicalValue,
    });
  }
  for (const entity of merged.values()) {
    await pool.query(
      `insert into doc_entities (doc_id, type, canonical_value, idf) values ($1,$2,$3,0)
       on conflict (doc_id, type, canonical_value) do nothing`,
      [docId, entity.type, entity.canonicalValue],
    );
  }
}

/**
 * ln(1 + N/df): smoothed so an entity present in every document still contributes a
 * little, instead of the plain ln(N/df) which zeroes it and silently drops the arm
 * for documents that match on nothing else.
 */
export async function refreshIdf(pool: Pool): Promise<void> {
  await pool.query(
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
