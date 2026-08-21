import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Pool } from 'pg';
import { createPool } from '../../src/db/pool.js';
import { runMigrations } from '../../src/db/migrate.js';
import { search } from '../../src/retrieval/search.js';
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
