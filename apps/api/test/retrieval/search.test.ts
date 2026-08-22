import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Pool } from 'pg';
import { createPool } from '../../src/db/pool.js';
import { runMigrations } from '../../src/db/migrate.js';
import { search, toOrQuery, MAX_QUERY_TERMS } from '../../src/retrieval/search.js';
import { seedTestCorpus, clearTestCorpus, fakeVector, DOCS } from '../helpers/seed-corpus.js';

let pool: Pool;
let ids: Record<string, string>;

// The arms are what talk to the model in production; here a deterministic stand-in
// keeps the ranking assertions stable and the suite fast.
const embedder = { embed: async (text: string) => fakeVector(text) };

/** The corpus is shared across suites; rank within this file's documents is the claim. */
function seeded(matches: Array<{ docId: string }>): string[] {
  const mine = new Set(Object.values(ids));
  return matches.map((m) => m.docId).filter((id) => mine.has(id));
}

beforeAll(async () => {
  pool = createPool();
  await runMigrations(pool);
  await clearTestCorpus(pool, 'search');
  ids = await seedTestCorpus(pool, 'search');
});
afterAll(async () => {
  await clearTestCorpus(pool, 'search');
  await pool.end();
});

describe('search', () => {
  it('returns the document that every arm agrees on first', async () => {
    const matches = await search(
      { pool, embedder },
      {
        situationText: DOCS[0].symptoms,
        entities: [{ type: 'ERROR_CODE', canonicalValue: 'ERR_9001' }],
        limit: 20,
      },
    );
    expect(seeded(matches)[0]).toBe(ids.pool);
  });

  it('returns the resolution, not the matched text', async () => {
    const matches = await search(
      { pool, embedder },
      { situationText: DOCS[0].symptoms, entities: [], limit: 20 },
    );
    const top = matches.find((m) => m.docId === ids.pool);
    expect(top?.resolution).toBe(DOCS[0].resolution);
  });

  it('explains a match with its per-signal contributions', async () => {
    const matches = await search(
      { pool, embedder },
      {
        situationText: DOCS[0].symptoms,
        entities: [{ type: 'ERROR_CODE', canonicalValue: 'ERR_9001' }],
        limit: 20,
      },
    );
    const top = matches.find((m) => m.docId === ids.pool);
    expect(top?.signals.entity).not.toBeNull();
    expect(top?.signals.lexical).not.toBeNull();
    expect(top?.signals.semantic).not.toBeNull();
    expect(top?.score).toBeGreaterThan(0);
  });

  it('honours the limit', async () => {
    const matches = await search(
      { pool, embedder },
      { situationText: 'pool or certificate or cache', entities: [], limit: 1 },
    );
    expect(matches).toHaveLength(1);
  });

  it('can be run with an arm disabled, for the ablation', async () => {
    const matches = await search(
      { pool, embedder, config: { entity: false, lexical: true, semantic: false } },
      {
        situationText: 'intermediate certificate expired',
        entities: [{ type: 'ERROR_CODE', canonicalValue: 'ERR_9001' }],
        limit: 20,
      },
    );
    // With the entity arm off, the error code cannot pull the pool document up.
    expect(seeded(matches)[0]).toBe(ids.cert);
    const top = matches.find((m) => m.docId === ids.cert);
    expect(top?.signals.entity).toBeNull();
    expect(top?.signals.semantic).toBeNull();
  });

  it('returns an empty list when nothing matches at all', async () => {
    const matches = await search(
      { pool, embedder, config: { entity: true, lexical: true, semantic: false } },
      { situationText: 'zebra giraffe elephant', entities: [] },
    );
    expect(matches).toEqual([]);
  });
});

describe('search — provenance', () => {
  it('reports where each document came from', async () => {
    // The rail labels a match "Ours" or "Public", and the whole thesis is that a
    // previous incident can come back. A hardcoded source would show the system's
    // own memory as somebody else's blog post.
    const matches = await search(
      { pool, embedder },
      { situationText: DOCS[0].symptoms, entities: [], limit: 20 },
    );

    expect(matches.find((m) => m.docId === ids.pool)?.source).toBe('MINED_PUBLIC');
  });

  it('reports a document written by a previous incident as ours', async () => {
    await pool.query(`update knowledge_docs set source = 'INCIDENT' where id = $1`, [ids.pool]);
    try {
      const matches = await search(
        { pool, embedder },
        { situationText: DOCS[0].symptoms, entities: [], limit: 20 },
      );
      expect(matches.find((m) => m.docId === ids.pool)?.source).toBe('INCIDENT');
    } finally {
      await pool.query(`update knowledge_docs set source = 'MINED_PUBLIC' where id = $1`, [
        ids.pool,
      ]);
    }
  });
});

describe('toOrQuery — bounded', () => {
  it('keeps a short situation whole, minus the words postgres would drop anyway', () => {
    expect(toOrQuery('checkout is down')).toBe('checkout or down');
  });

  it('caps a long situation, because ts_rank_cd is not indexable', () => {
    // Measured: 30 ORed terms costs ~90 ms over 698 chunks, 47 costs ~255 ms, and a
    // real call keeps growing. The index finds the rows quickly; ranking them is the
    // cost, and ranking every chunk is what an unbounded query asks for.
    const long = Array.from({ length: 80 }, (_, i) => `word${i}`).join(' ');
    expect(toOrQuery(long).split(' or ')).toHaveLength(MAX_QUERY_TERMS);
  });

  it('keeps identifier-shaped tokens over ordinary words', () => {
    // The discriminating tokens in this domain are the ones with punctuation or
    // digits in them. Dropping ERR_5011 to keep "the deploy was slow" would cut
    // exactly the term the search is for.
    const words = Array.from({ length: 60 }, (_, i) => `filler${i}`).join(' ');
    const query = toOrQuery(`${words} ERR_5011 payment-svc db/pool.ts`);

    for (const identifier of ['err_5011', 'payment-svc', 'db/pool.ts']) {
      expect(query).toContain(identifier);
    }
  });

  it('prefers what was said most recently among ordinary words', () => {
    // situationText is built newest-last, and a war room's last sentence is the one
    // about the failure it is currently looking at. Alphabetic fillers on purpose:
    // anything with a digit in it counts as an identifier and outranks them.
    const alphabet = 'abcdefghijklmnopqrstuvwxyz';
    const early = [...alphabet]
      .flatMap((a) => [...alphabet.slice(0, 3)].map((b) => `zz${a}${b}`))
      .slice(0, 60)
      .join(' ');
    const query = toOrQuery(`${early} lately spoken words`);

    expect(query).toContain('spoken');
    expect(query).not.toContain('zzaa');
  });

  it('still deduplicates', () => {
    expect(toOrQuery('pool pool pool')).toBe('pool');
  });

  it('still drops the tsquery operators', () => {
    expect(toOrQuery('checkout and down or upstream')).toBe('checkout or down or upstream');
  });
});
