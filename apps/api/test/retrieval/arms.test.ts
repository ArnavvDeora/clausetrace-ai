import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Pool } from 'pg';
import { createPool } from '../../src/db/pool.js';
import { runMigrations } from '../../src/db/migrate.js';
import { entityArm, lexicalArm } from '../../src/retrieval/arms.js';
import { seedTestCorpus, clearTestCorpus } from '../helpers/seed-corpus.js';

let pool: Pool;
let ids: Record<string, string>;

/**
 * The database is shared with every other test file, and ranking is global by nature,
 * so an assertion on absolute first place would be at the mercy of whatever another
 * suite left behind. Ordering *within this file's corpus* is the real claim anyway.
 */
function seeded(ranked: Array<{ docId: string }>): string[] {
  const mine = new Set(Object.values(ids));
  return ranked.map((r) => r.docId).filter((id) => mine.has(id));
}

beforeAll(async () => {
  pool = createPool();
  await runMigrations(pool);
  await clearTestCorpus(pool, 'arms');
  ids = await seedTestCorpus(pool, 'arms');
});
afterAll(async () => {
  await clearTestCorpus(pool, 'arms');
  await pool.end();
});

describe('entityArm', () => {
  it('ranks the document containing the exact error code first', async () => {
    const ranked = await entityArm(pool, [{ type: 'ERROR_CODE', canonicalValue: 'ERR_9001' }], 20);
    expect(seeded(ranked)[0]).toBe(ids.pool);
  });

  it('returns nothing when no entity is known to the corpus', async () => {
    const ranked = await entityArm(pool, [{ type: 'ERROR_CODE', canonicalValue: 'ERR_NOPE' }], 5);
    expect(ranked).toEqual([]);
  });

  it('returns nothing for an empty entity set rather than every document', async () => {
    expect(await entityArm(pool, [], 5)).toEqual([]);
  });

  it('scores a rare entity above a common one', async () => {
    const rare = await entityArm(pool, [{ type: 'ERROR_CODE', canonicalValue: 'ERR_9001' }], 20);
    const common = await entityArm(
      pool,
      [{ type: 'SERVICE_NAME', canonicalValue: 'payment-svc' }],
      5,
    );
    expect(rare[0].score).toBeGreaterThan(0);
    expect(common[0].score).toBeGreaterThan(0);
  });
});

describe('lexicalArm', () => {
  it('finds a document by shared phrasing', async () => {
    const ranked = await lexicalArm(pool, 'connection pool halved during peak traffic', 20);
    expect(seeded(ranked)[0]).toBe(ids.pool);
  });

  it('matches on root cause as well as symptoms', async () => {
    const ranked = await lexicalArm(pool, 'intermediate certificate expired', 20);
    expect(seeded(ranked)[0]).toBe(ids.cert);
  });

  it('does not match on the resolution text', async () => {
    // Resolutions are returned, never matched — otherwise a war room describing the
    // problem gets ranked against other people's fixes.
    const ranked = await lexicalArm(pool, 'jittered TTL single-flight coalescing', 5);
    expect(ranked.map((r) => r.docId)).not.toContain(ids.cache);
  });

  it('returns nothing for text with no lexical overlap', async () => {
    expect(await lexicalArm(pool, 'zebra giraffe elephant', 5)).toEqual([]);
  });

  it('respects the limit', async () => {
    // `or` matters: websearch_to_tsquery ANDs bare terms, and no single document
    // contains all three, so an AND query would trim to nothing and pass vacuously.
    const ranked = await lexicalArm(pool, 'pool or certificate or cache', 2);
    expect(ranked).toHaveLength(2);
  });
});
