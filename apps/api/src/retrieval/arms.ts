import type { Pool } from 'pg';
import { toVectorLiteral } from '@clausetrace/embed';
import type { QueryEntity, RankedDoc, SearchScope } from './types.js';

/**
 * Symptoms and root cause are what a live war room produces; summaries and decisions
 * are what every other meeting leaves behind. Resolutions are the answer, not the
 * question, so they are never matched against. Passages are what a team's own documents say.
 */
const MATCHED_KINDS = ['SYMPTOMS', 'ROOT_CAUSE', 'SUMMARY', 'DECISION', 'PASSAGE'];

/**
 * Appended to each arm's where clause. Null parameters mean "no restriction", so an
 * unscoped search (the eval harness, /api/search) runs exactly as before.
 */
function scopeSql(first: number): string {
  return `and ($${first}::uuid is null or d.org_id is null or d.org_id = $${first}::uuid)
          and ($${first + 1}::uuid is null or d.meeting_id is null or d.meeting_id <> $${first + 1}::uuid)
          and ($${first + 2}::doc_source[] is null or d.source = any($${first + 2}::doc_source[]))`;
}

function scopeParams(
  scope: SearchScope | undefined,
): [string | null, string | null, string[] | null] {
  return [scope?.orgId ?? null, scope?.excludeMeetingId ?? null, scope?.sources ?? null];
}

export async function entityArm(
  pool: Pool,
  entities: QueryEntity[],
  limit: number,
  scope?: SearchScope,
): Promise<RankedDoc[]> {
  if (entities.length === 0) return [];

  const { rows } = await pool.query(
    `select de.doc_id, sum(de.idf)::float8 as score
       from doc_entities de
       join knowledge_docs d on d.id = de.doc_id
      where (de.type, de.canonical_value) in (
              select * from unnest($1::entity_type[], $2::text[])
            )
        ${scopeSql(4)}
      group by de.doc_id
      order by score desc
      limit $3`,
    [
      entities.map((e) => e.type),
      entities.map((e) => e.canonicalValue),
      limit,
      ...scopeParams(scope),
    ],
  );

  return rows.map((r) => ({ docId: r.doc_id as string, score: Number(r.score) }));
}

export async function lexicalArm(
  pool: Pool,
  text: string,
  limit: number,
  scope?: SearchScope,
): Promise<RankedDoc[]> {
  // websearch_to_tsquery never throws on arbitrary user text, unlike to_tsquery.
  const { rows } = await pool.query(
    `select c.doc_id, max(ts_rank_cd(c.tsv, q))::float8 as score
       from knowledge_chunks c
       join knowledge_docs d on d.id = c.doc_id,
            websearch_to_tsquery('english', $1) q
      where c.kind = any($2::chunk_kind[])
        and c.tsv @@ q
        ${scopeSql(4)}
      group by c.doc_id
      order by score desc
      limit $3`,
    [text, MATCHED_KINDS, limit, ...scopeParams(scope)],
  );

  return rows.map((r) => ({ docId: r.doc_id as string, score: Number(r.score) }));
}

/**
 * The scope filter sits inside `nearest`, so the shortlist is drawn from documents the
 * meeting may see. Filtering after a global top-k would let the public corpus crowd a
 * team's few documents out of the shortlist entirely; at a few thousand chunks the
 * exact scan this can force is cheap.
 */
export async function semanticArm(
  pool: Pool,
  queryVector: Float32Array,
  limit: number,
  scope?: SearchScope,
): Promise<RankedDoc[]> {
  const { rows } = await pool.query(
    `with nearest as (
       select c.doc_id, 1 - (c.embedding <=> $1::vector) as score
         from knowledge_chunks c
         join knowledge_docs d on d.id = c.doc_id
        where c.kind = any($2::chunk_kind[])
          ${scopeSql(5)}
        order by c.embedding <=> $1::vector
        limit $3
     )
     select doc_id, max(score)::float8 as score
       from nearest
      group by doc_id
      order by score desc
      limit $4`,
    [toVectorLiteral(queryVector), MATCHED_KINDS, limit * 4, limit, ...scopeParams(scope)],
  );

  return rows.map((r) => ({ docId: r.doc_id as string, score: Number(r.score) }));
}

export { MATCHED_KINDS };
