import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import type { Pool } from 'pg';
import { createPool } from '../../src/db/pool.js';
import { runMigrations } from '../../src/db/migrate.js';
import {
  chunkTexts,
  upsertKnowledgeDoc,
  replaceChunks,
  replaceDocEntities,
  refreshIdf,
} from '../../src/db/knowledge.js';

let pool: Pool;

const base = {
  source: 'MINED_PUBLIC' as const,
  title: 'Checkout outage',
  symptoms: 'checkout-api returned ERR_5011 for eleven minutes',
  rootCause: 'the connection pool in src/db/pool.ts was halved by a deploy',
  resolution: 'rolled back and raised the ceiling',
  sourceUrl: 'https://example.test/pm/1',
  contentHash: 'hash-1',
};

/** A vector whose values are distinct per seed, so chunks are distinguishable. */
function vec(seed: number): Float32Array {
  return Float32Array.from({ length: 384 }, (_, i) => ((i + seed) % 17) / 17);
}

beforeAll(async () => {
  pool = createPool();
  await runMigrations(pool);
});
afterAll(async () => {
  await pool.query("delete from knowledge_docs where source_url like 'https://example.test/pm/%'");
  await pool.end();
});
beforeEach(async () => {
  await pool.query("delete from knowledge_docs where source_url like 'https://example.test/pm/%'");
});

describe('chunkTexts', () => {
  it('produces one chunk per populated section', () => {
    expect(chunkTexts(base).map((c) => c.kind)).toEqual(['SYMPTOMS', 'ROOT_CAUSE', 'RESOLUTION']);
  });

  it('adds a timeline chunk only when there is a timeline', () => {
    const withTimeline = { ...base, timeline: [{ ts: '14:02', text: 'alert fired' }] };
    expect(chunkTexts(withTimeline).map((c) => c.kind)).toContain('TIMELINE');
  });
});

describe('upsertKnowledgeDoc', () => {
  it('inserts a new document', async () => {
    const { id, changed } = await upsertKnowledgeDoc(pool, base);
    expect(changed).toBe(true);
    const { rows } = await pool.query('select title from knowledge_docs where id = $1', [id]);
    expect(rows[0].title).toBe('Checkout outage');
  });

  it('is a no-op when the content hash is unchanged', async () => {
    const first = await upsertKnowledgeDoc(pool, base);
    const second = await upsertKnowledgeDoc(pool, base);
    expect(second.id).toBe(first.id);
    expect(second.changed).toBe(false);
  });

  it('updates in place when the content changed', async () => {
    const first = await upsertKnowledgeDoc(pool, base);
    const second = await upsertKnowledgeDoc(pool, {
      ...base,
      resolution: 'a better fix',
      contentHash: 'hash-2',
    });
    expect(second.id).toBe(first.id);
    expect(second.changed).toBe(true);
    const { rows } = await pool.query('select resolution from knowledge_docs where id = $1', [
      first.id,
    ]);
    expect(rows[0].resolution).toBe('a better fix');
  });
});

describe('replaceChunks', () => {
  it('stores chunks with their embeddings', async () => {
    const { id } = await upsertKnowledgeDoc(pool, base);
    await replaceChunks(pool, id, [
      { kind: 'SYMPTOMS', text: base.symptoms, embedding: vec(1) },
      { kind: 'ROOT_CAUSE', text: base.rootCause, embedding: vec(2) },
    ]);
    const { rows } = await pool.query(
      'select count(*)::int as n from knowledge_chunks where doc_id=$1',
      [id],
    );
    expect(rows[0].n).toBe(2);
  });

  it('replaces rather than duplicating on a re-seed', async () => {
    const { id } = await upsertKnowledgeDoc(pool, base);
    const chunks = [{ kind: 'SYMPTOMS' as const, text: base.symptoms, embedding: vec(1) }];
    await replaceChunks(pool, id, chunks);
    await replaceChunks(pool, id, chunks);
    const { rows } = await pool.query(
      'select count(*)::int as n from knowledge_chunks where doc_id=$1',
      [id],
    );
    expect(rows[0].n).toBe(1);
  });
});

describe('replaceDocEntities', () => {
  it('extracts and stores the entities found in the document text', async () => {
    const { id } = await upsertKnowledgeDoc(pool, base);
    await replaceDocEntities(pool, id, `${base.symptoms} ${base.rootCause}`);
    const { rows } = await pool.query(
      'select type, canonical_value from doc_entities where doc_id=$1 order by canonical_value',
      [id],
    );
    const found = rows.map((r) => `${r.type}:${r.canonical_value}`);
    expect(found).toContain('ERROR_CODE:ERR_5011');
    expect(found).toContain('SERVICE_NAME:checkout-api');
    expect(found).toContain('FILE_PATH:src/db/pool.ts');
  });
});

describe('refreshIdf', () => {
  it('scores a rare entity above a ubiquitous one', async () => {
    // Both identifiers are invented for this test and written by it. The earlier
    // version used ERR_5011 and checkout-api, which appear throughout the mined
    // corpus and in every post-mortem the demo writes — so the two frequencies drew
    // level and the test failed on a claim about IDF that was really a claim about
    // whatever else happened to be in the database.
    const RARE = 'ERR_IDF1';
    const COMMON = 'idf-common-svc';

    const docs = [];
    for (let i = 0; i < 4; i += 1) {
      docs.push(
        await upsertKnowledgeDoc(pool, {
          ...base,
          sourceUrl: `https://example.test/idf/${i}`,
          contentHash: `idf-hash-${i}`,
        }),
      );
    }

    // The rare one appears in a single document; the common one in all four.
    await replaceDocEntities(pool, docs[0]!.id, `${RARE} seen in ${COMMON}`);
    for (const doc of docs.slice(1)) {
      await replaceDocEntities(pool, doc.id, `${COMMON} again`);
    }

    await refreshIdf(pool);

    const { rows } = await pool.query(
      `select canonical_value, idf from doc_entities
        where doc_id = $1 and canonical_value in ($2, $3)`,
      [docs[0]!.id, RARE, COMMON],
    );
    const idf = Object.fromEntries(rows.map((r) => [r.canonical_value, Number(r.idf)]));
    expect(idf[RARE]).toBeGreaterThan(idf[COMMON]);
  });
});

describe('replaceDocEntities — mined identifiers', () => {
  it('stores identifiers the miner took from the article', async () => {
    const { id } = await upsertKnowledgeDoc(pool, base);
    await replaceDocEntities(pool, id, 'a summary with no identifiers in it at all', [
      { type: 'ERROR_CODE', canonicalValue: 'ERR_7788' },
      { type: 'API_ENDPOINT', canonicalValue: 'POST /api/pay' },
    ]);

    const { rows } = await pool.query(
      'select type, canonical_value from doc_entities where doc_id=$1 order by canonical_value',
      [id],
    );
    const found = rows.map((r) => `${r.type}:${r.canonical_value}`);
    expect(found).toContain('ERROR_CODE:ERR_7788');
    expect(found).toContain('API_ENDPOINT:POST /api/pay');
  });

  it('merges them with whatever the summary itself contains', async () => {
    const { id } = await upsertKnowledgeDoc(pool, base);
    await replaceDocEntities(pool, id, 'checkout-api returned ERR_5011', [
      { type: 'ERROR_CODE', canonicalValue: 'ERR_7788' },
    ]);

    const { rows } = await pool.query('select canonical_value from doc_entities where doc_id=$1', [
      id,
    ]);
    const values = rows.map((r) => r.canonical_value);
    expect(values).toContain('ERR_5011');
    expect(values).toContain('ERR_7788');
    expect(values).toContain('checkout-api');
  });

  it('does not duplicate an identifier present in both', async () => {
    const { id } = await upsertKnowledgeDoc(pool, base);
    await replaceDocEntities(pool, id, 'saw ERR_5011 today', [
      { type: 'ERROR_CODE', canonicalValue: 'ERR_5011' },
    ]);

    const { rows } = await pool.query(
      "select count(*)::int as n from doc_entities where doc_id=$1 and canonical_value='ERR_5011'",
      [id],
    );
    expect(rows[0].n).toBe(1);
  });
});

describe('replaceDocEntities — validating what the miner stored', () => {
  async function valuesFor(docId: string): Promise<string[]> {
    const { rows } = await pool.query(
      'select canonical_value from doc_entities where doc_id=$1 order by canonical_value',
      [docId],
    );
    return rows.map((r) => r.canonical_value as string);
  }

  it('keeps an identifier the current extractor still recognises', async () => {
    const { id } = await upsertKnowledgeDoc(pool, base);
    await replaceDocEntities(pool, id, 'prose with nothing in it', [
      { type: 'SERVICE_NAME', canonicalValue: 'payment-svc' },
    ]);
    expect(await valuesFor(id)).toContain('payment-svc');
  });

  it('drops one the extractor no longer accepts', async () => {
    // Corpus files are mined once and read many times, so a document mined under a
    // looser rule still carries its junk. Re-validating at seed time cleans those
    // without depending on a re-mine that costs a day of provider quota.
    const { id } = await upsertKnowledgeDoc(pool, base);
    await replaceDocEntities(pool, id, 'prose with nothing in it', [
      { type: 'SERVICE_NAME', canonicalValue: 'real-time' },
      { type: 'SERVICE_NAME', canonicalValue: 'third-party' },
    ]);
    expect(await valuesFor(id)).toEqual([]);
  });

  it('drops a stored path that was a sentence boundary', async () => {
    const { id } = await upsertKnowledgeDoc(pool, base);
    await replaceDocEntities(pool, id, 'prose', [
      { type: 'FILE_PATH', canonicalValue: 'slow/stopping.If' },
    ]);
    expect(await valuesFor(id)).toEqual([]);
  });

  it('keeps a real file path and a real error code', async () => {
    const { id } = await upsertKnowledgeDoc(pool, base);
    await replaceDocEntities(pool, id, 'prose', [
      { type: 'FILE_PATH', canonicalValue: 'src/db/pool.ts' },
      { type: 'ERROR_CODE', canonicalValue: 'ERR_5011' },
    ]);
    const values = await valuesFor(id);
    expect(values).toContain('src/db/pool.ts');
    expect(values).toContain('ERR_5011');
  });

  it('drops an identifier whose stored type no longer matches its shape', async () => {
    const { id } = await upsertKnowledgeDoc(pool, base);
    await replaceDocEntities(pool, id, 'prose', [
      { type: 'ERROR_CODE', canonicalValue: 'payment-svc' },
    ]);
    expect(await valuesFor(id)).toEqual([]);
  });
});
