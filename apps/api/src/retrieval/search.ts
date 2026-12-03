import type { Pool } from 'pg';
import type { DocumentKind } from '@clausetrace/shared';
import { entityArm, lexicalArm, semanticArm } from './arms.js';
import { fuse, type Ranking } from './rrf.js';
import { timeArms, type ArmTimings } from './timing.js';
import type { ArmName, DocSource, QueryEntity, RankedDoc, SearchScope } from './types.js';

export type { DocSource, SearchScope } from './types.js';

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
  /** Omitted by the eval harness and /api/search, which search everything. */
  scope?: SearchScope;
}

export interface Match {
  docId: string;
  title: string;
  resolution: string;
  rootCause: string;
  /**
   * What the document says around its answer: a meeting's summary, a post-mortem's
   * symptoms, the meeting a decision came from. Where a "why" lives.
   */
  context: string;
  /** Where the document came from. The rail says "Ours" for MEETING. */
  source: DocSource;
  sourceUrl: string | null;
  /** The meeting that wrote it, for a team's own memory; null for the public corpus. */
  meetingId: string | null;
  createdAt: string;
  score: number;
  signals: Record<ArmName, number | null>;
  /** For a document passage: what the team says the document is. Absent for other sources. */
  documentKind?: DocumentKind | null;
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
 * Postgres strips these itself, but not before they have taken slots under the cap
 * below — so they go early, where they cost nothing.
 */
const STOPWORDS = new Set([
  'the', 'and', 'for', 'are', 'was', 'were', 'that', 'this', 'with', 'from', 'have',
  'has', 'had', 'but', 'you', 'all', 'can', 'our', 'out', 'get', 'got', 'its', 'it',
  'is', 'in', 'on', 'at', 'to', 'of', 'we', 'be', 'so', 'up', 'as', 'if', 'no',
  'just', 'like', 'okay', 'yeah', 'now', 'then', 'they', 'them', 'what', 'when',
]);

/**
 * A bound on the tail, not a tuning knob. Measured on the dev split, capping costs
 * accuracy at every setting low enough to save time: at 30 terms the lexical arm's
 * MRR falls from 0.978 to 0.828, at 20 to 0.678. At 45 it is indistinguishable from
 * uncapped, because these queries carry about 47 terms — so the default barely binds
 * and buys almost nothing.
 *
 * It is here for the case the benchmark does not contain: `situationText` is windowed
 * to the last sixty seconds of a call, and a room talking quickly through a bad
 * minute can put far more than 47 distinct terms in that window. `ts_rank_cd` has to score
 * every matching chunk and ranking is not indexable, so the cost of an unbounded
 * query grows with how much was said. This stops that, and does not pretend to be the
 * fix for the p95 already measured.
 */
export const MAX_QUERY_TERMS = Number(process.env.RETRIEVAL_MAX_QUERY_TERMS ?? 45);

/** Punctuation or digits inside a token is what an identifier looks like here. */
const looksLikeIdentifier = (term: string): boolean => /[0-9._/-]/.test(term);

/**
 * Retrieval wants documents sharing *some* of the situation, and websearch_to_tsquery
 * ANDs bare terms — so passing a sentence through unchanged demands that a document
 * contain every word of it, and appending an error code then narrows it to nothing.
 * Joining with `or` makes ts_rank_cd do the discriminating, which is its job.
 *
 * Capped, and the choice of which terms survive is not arbitrary: identifiers first,
 * because they are what discriminates in this domain, then the most recent words,
 * because situation text is built newest-last and a room's last sentence is about the
 * failure it is currently looking at.
 */
export function toOrQuery(text: string): string {
  const terms = text
    .toLowerCase()
    .split(/[^\w./-]+/)
    .filter((t) => t.length > 1 && !OPERATORS.has(t) && !STOPWORDS.has(t));

  const unique = [...new Set(terms)];
  if (unique.length <= MAX_QUERY_TERMS) return unique.join(' or ');

  const kept = new Set(
    unique
      .map((term, index) => ({ term, index }))
      .sort((a, b) => {
        const byKind = Number(looksLikeIdentifier(b.term)) - Number(looksLikeIdentifier(a.term));
        return byKind !== 0 ? byKind : b.index - a.index;
      })
      .slice(0, MAX_QUERY_TERMS)
      .map((t) => t.term),
  );

  // Emitted in the order they were said, which keeps the query readable in a log.
  return unique.filter((term) => kept.has(term)).join(' or ');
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
      config.entity
        ? entityArm(deps.pool, req.entities, CANDIDATES_PER_ARM, req.scope)
        : Promise.resolve([]),
    lexical: () =>
      config.lexical
        ? lexicalArm(deps.pool, lexicalText, CANDIDATES_PER_ARM, req.scope)
        : Promise.resolve([]),
    // The embed is inside the semantic arm's timing on purpose: it is work that arm
    // requires, and attributing it elsewhere would flatter the number.
    semantic: () =>
      config.semantic
        ? deps.embedder
            .embed(req.situationText)
            .then((v) => semanticArm(deps.pool, v, CANDIDATES_PER_ARM, req.scope))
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
    `select id, title, resolution, root_cause, symptoms, source, source_url, meeting_id, created_at
       from knowledge_docs where id = any($1::uuid[])`,
    [fused.map((f) => f.docId)],
  );
  const meta = new Map(rows.map((r) => [r.id as string, r]));

  return fused.map((f) => {
    const row = meta.get(f.docId);
    return {
      docId: f.docId,
      title: (row?.title as string | undefined) ?? '',
      resolution: (row?.resolution as string | undefined) ?? '',
      rootCause: (row?.root_cause as string | undefined) ?? '',
      context: (row?.symptoms as string | undefined) ?? '',
      source: (row?.source as DocSource | undefined) ?? 'MINED_PUBLIC',
      sourceUrl: (row?.source_url as string | null | undefined) ?? null,
      meetingId: (row?.meeting_id as string | null | undefined) ?? null,
      createdAt: row ? new Date(row.created_at as string).toISOString() : '',
      score: f.score,
      signals: f.signals,
    };
  });
}
