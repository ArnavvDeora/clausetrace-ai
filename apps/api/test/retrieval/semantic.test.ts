import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Pool } from 'pg';
import { createPool } from '../../src/db/pool.js';
import { runMigrations } from '../../src/db/migrate.js';
import { semanticArm } from '../../src/retrieval/arms.js';
import { seedTestCorpus, clearTestCorpus, fakeVector, DOCS } from '../helpers/seed-corpus.js';

let pool: Pool;
let ids: Record<string, string>;

/** The chunk index is shared with every other suite; rank within this corpus is the claim. */
function seeded(ranked: Array<{ docId: string; score: number }>): Array<{ docId: string; score: number }> {
  const mine = new Set(Object.values(ids));
  return ranked.filter((r) => mine.has(r.docId));
}

beforeAll(async () => {
  pool = createPool();
  await runMigrations(pool);
  await clearTestCorpus(pool, 'semantic');
  ids = await seedTestCorpus(pool, 'semantic');
});
afterAll(async () => {
  await clearTestCorpus(pool, 'semantic');
  await pool.end();
});

describe('semanticArm', () => {
  it('ranks the document whose chunk vector the query matches', async () => {
    // The exact vector of the pool document's symptoms chunk must come back first.
    const ranked = seeded(await semanticArm(pool, fakeVector(DOCS[0].symptoms), 20));
    expect(ranked[0].docId).toBe(ids.pool);
  });

  it('scores an exact vector match at approximately 1', async () => {
    const ranked = seeded(await semanticArm(pool, fakeVector(DOCS[0].symptoms), 20));
    expect(ranked[0].score).toBeCloseTo(1, 3);
  });

  it('ranks the matching document above the others', async () => {
    // The chunk index is shared and other suites (and a real corpus) fill it, so an
    // unscoped top-20 can miss this corpus's second document. Rank inside a transaction
    // that hides every other document, then roll it back; nothing is left changed.
    const client = await pool.connect();
    try {
      await client.query('begin');
      await client.query('delete from knowledge_chunks where doc_id <> all($1::uuid[])', [
        Object.values(ids),
      ]);
      // The approximate vector index returns only its nearest few rows before the
      // filters apply, so force an exact scan over the (now tiny) table.
      await client.query('set local enable_indexscan = off');
      const ranked = await semanticArm(client as unknown as Pool, fakeVector(DOCS[1].symptoms), 20);
      expect(ranked.length).toBeGreaterThanOrEqual(2);
      expect(ranked[0].docId).toBe(ids.cert);
      expect(ranked[0].score).toBeGreaterThan(ranked[1].score);
    } finally {
      await client.query('rollback');
      client.release();
    }
  });

  it('respects the limit', async () => {
    const ranked = await semanticArm(pool, fakeVector('unrelated query text'), 1);
    expect(ranked).toHaveLength(1);
  });
});
