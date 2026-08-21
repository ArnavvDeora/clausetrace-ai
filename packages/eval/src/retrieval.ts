export function recallAtK(ranked: string[], relevant: string[], k: number): number {
  if (relevant.length === 0) return 0;
  const top = new Set(ranked.slice(0, k));
  const found = relevant.filter((r) => top.has(r)).length;
  return found / relevant.length;
}

/** The rank of the first relevant result, reciprocated. Zero when there is none. */
export function reciprocalRank(ranked: string[], relevant: string[]): number {
  const wanted = new Set(relevant);
  const index = ranked.findIndex((r) => wanted.has(r));
  return index === -1 ? 0 : 1 / (index + 1);
}

export function summariseRetrieval(
  results: Array<{ ranked: string[]; relevant: string[] }>,
  k: number,
): { recallAtK: number; mrr: number; queries: number } {
  if (results.length === 0) return { recallAtK: 0, mrr: 0, queries: 0 };

  const recall = results.reduce((sum, r) => sum + recallAtK(r.ranked, r.relevant, k), 0);
  const rr = results.reduce((sum, r) => sum + reciprocalRank(r.ranked, r.relevant), 0);

  return {
    recallAtK: recall / results.length,
    mrr: rr / results.length,
    queries: results.length,
  };
}
