import type { ArmName, RankedDoc } from './types.js';

export interface Ranking {
  arm: ArmName;
  docs: RankedDoc[];
}

export interface FusedDoc {
  docId: string;
  score: number;
  signals: Record<ArmName, number | null>;
}

/**
 * Reciprocal Rank Fusion, score = Σ 1 / (k + rank).
 *
 * Rank rather than score is the point: an IDF sum, a ts_rank_cd and a cosine live on
 * three incomparable scales, and normalising them would mean inventing weights. k = 60
 * is the standard damping constant — it keeps rank 1 from dwarfing rank 2.
 */
export function fuse(rankings: Ranking[], k = 60): FusedDoc[] {
  const byDoc = new Map<string, FusedDoc>();

  for (const { arm, docs } of rankings) {
    docs.forEach((doc, index) => {
      const contribution = 1 / (k + index + 1);
      const existing: FusedDoc = byDoc.get(doc.docId) ?? {
        docId: doc.docId,
        score: 0,
        signals: { entity: null, lexical: null, semantic: null },
      };

      existing.score += contribution;
      existing.signals[arm] = contribution;
      byDoc.set(doc.docId, existing);
    });
  }

  return [...byDoc.values()].sort((a, b) => b.score - a.score);
}
