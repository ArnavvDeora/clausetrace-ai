import type { Pool } from 'pg';
import { entityArm, lexicalArm, semanticArm } from './arms.js';
import { fuse, type Ranking } from './rrf.js';
import { timeArms, type ArmTimings } from './timing.js';
import type { ArmName, QueryEntity, RankedDoc } from './types.js';

export interface RetrievalConfig {
  entity: boolean;
  lexical: boolean;
  semantic: boolean;
}

export const DEFAULT_CONFIG: RetrievalConfig = { entity: true, lexical: true, semantic: true };

export interface SearchRequest {
  situationText: string;
  entities: QueryEntity[];
  limit?: number;
}

export interface Match {
  docId: string;
  title: string;
  resolution: string;
  /** Where the document came from. The rail says "Ours" for INCIDENT. */
  source: 'MINED_PUBLIC' | 'SYNTHETIC' | 'AUTHORED' | 'INCIDENT';
  sourceUrl: string | null;
  score: number;
  signals: Record<ArmName, number | null>;
}

export interface SearchDeps {
  pool: Pool;
  embedder: { embed(text: string): Promise<Float32Array> };
  config?: RetrievalConfig;
  /**
   * Called with how long each arm took. The stage-level p95 says retrieval is over
   * its budget; this says which arm to look at.
   */
  onArmTimings?: (timings: ArmTimings & { totalMs: number }) => void;
}

/** Each arm returns more candidates than the caller wants, so fusion has something to reorder. */
const CANDIDATES_PER_ARM = 50;

/** `or` is an operator to websearch_to_tsquery, so it must not survive as a search term. */
const OPERATORS = new Set(['or', 'and', 'not']);

/**
 * Retrieval wants documents sharing *some* of the situation, and websearch_to_tsquery
 * ANDs bare terms — so passing a sentence through unchanged demands that a document
 * contain every word of it, and appending an error code then narrows it to nothing.
 * Joining with `or` makes ts_rank_cd do the discriminating, which is its job.
 */
export function toOrQuery(text: string): string {
  const terms = text
    .toLowerCase()
    .split(/[^\w./-]+/)
    .filter((t) => t.length > 1 && !OPERATORS.has(t));
  return [...new Set(terms)].join(' or ');
}

export async function search(deps: SearchDeps, req: SearchRequest): Promise<Match[]> {
  const config = deps.config ?? DEFAULT_CONFIG;
  const limit = req.limit ?? 5;

  // The lexical arm sees the entity values too — an identifier is a strong literal
  // token, and ts_rank_cd rewards it even when the surrounding prose differs.
  const lexicalText = toOrQuery(
    [req.situationText, ...req.entities.map((e) => e.canonicalValue)].join(' '),
  );

  const timed = await timeArms<RankedDoc[]>({
    entity: () =>
      config.entity ? entityArm(deps.pool, req.entities, CANDIDATES_PER_ARM) : Promise.resolve([]),
    lexical: () =>
      config.lexical ? lexicalArm(deps.pool, lexicalText, CANDIDATES_PER_ARM) : Promise.resolve([]),
    // The embed is inside the semantic arm's timing on purpose: it is work that arm
    // requires, and attributing it elsewhere would flatter the number.
    semantic: () =>
      config.semantic
        ? deps.embedder
            .embed(req.situationText)
            .then((v) => semanticArm(deps.pool, v, CANDIDATES_PER_ARM))
        : Promise.resolve([]),
  });

  deps.onArmTimings?.({ ...timed.timings, totalMs: timed.totalMs });
  const { entity, lexical, semantic } = timed.results;

  const rankings: Ranking[] = [];
  if (config.entity) rankings.push({ arm: 'entity', docs: entity });
  if (config.lexical) rankings.push({ arm: 'lexical', docs: lexical });
  if (config.semantic) rankings.push({ arm: 'semantic', docs: semantic });

  const fused = fuse(rankings).slice(0, limit);
  if (fused.length === 0) return [];

  const { rows } = await deps.pool.query(
    `select id, title, resolution, source, source_url from knowledge_docs where id = any($1::uuid[])`,
    [fused.map((f) => f.docId)],
  );
  const meta = new Map<
    string,
    { title: string; resolution: string; source: Match['source']; source_url: string | null }
  >(
    rows.map((r) => [
      r.id as string,
      {
        title: r.title as string,
        resolution: r.resolution as string,
        source: r.source as Match['source'],
        source_url: r.source_url,
      },
    ]),
  );

  return fused.map((f) => {
    const row = meta.get(f.docId);
    return {
      docId: f.docId,
      title: row?.title ?? '',
      resolution: row?.resolution ?? '',
      source: row?.source ?? 'MINED_PUBLIC',
      sourceUrl: row?.source_url ?? null,
      score: f.score,
      signals: f.signals,
    };
  });
}
