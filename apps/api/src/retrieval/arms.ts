import type { Pool } from 'pg';
import { toVectorLiteral } from '@clausetrace/embed';
import type { QueryEntity, RankedDoc } from './types.js';

/** Symptoms and root cause are what a live war room produces; resolutions are the answer. */
const MATCHED_KINDS = ['SYMPTOMS', 'ROOT_CAUSE'];

export async function entityArm(
  pool: Pool,
  entities: QueryEntity[],
  limit: number,
): Promise<RankedDoc[]> {
  if (entities.length === 0) return [];

  const { rows } = await pool.query(
    `select doc_id, sum(idf)::float8 as score
       from doc_entities
      where (type, canonical_value) in (
              select * from unnest($1::entity_type[], $2::text[])
            )
      group by doc_id
      order by score desc
      limit $3`,
    [entities.map((e) => e.type), entities.map((e) => e.canonicalValue), limit],
  );

  return rows.map((r) => ({ docId: r.doc_id as string, score: Number(r.score) }));
}

export async function lexicalArm(pool: Pool, text: string, limit: number): Promise<RankedDoc[]> {
  // websearch_to_tsquery never throws on arbitrary user text, unlike to_tsquery.
  const { rows } = await pool.query(
    `select doc_id, max(ts_rank_cd(tsv, q))::float8 as score
       from knowledge_chunks, websearch_to_tsquery('english', $1) q
      where kind = any($2::chunk_kind[])
        and tsv @@ q
      group by doc_id
      order by score desc
      limit $3`,
    [text, MATCHED_KINDS, limit],
  );

  return rows.map((r) => ({ docId: r.doc_id as string, score: Number(r.score) }));
}

/**
 * The inner `order by … limit` is what the hnsw index accelerates; the roll-up to
 * documents happens over that shortlist. Grouping first would force a full scan and
 * make the index decorative. Four chunks per requested document is enough headroom
 * for several chunks of the same document crowding the shortlist.
 */
export async function semanticArm(
  pool: Pool,
  queryVector: Float32Array,
  limit: number,
): Promise<RankedDoc[]> {
  const { rows } = await pool.query(
    `with nearest as (
       select doc_id, 1 - (embedding <=> $1::vector) as score
         from knowledge_chunks
        where kind = any($2::chunk_kind[])
        order by embedding <=> $1::vector
        limit $3
     )
     select doc_id, max(score)::float8 as score
       from nearest
      group by doc_id
      order by score desc
      limit $4`,
    [toVectorLiteral(queryVector), MATCHED_KINDS, limit * 4, limit],
  );

  return rows.map((r) => ({ docId: r.doc_id as string, score: Number(r.score) }));
}

export { MATCHED_KINDS };
