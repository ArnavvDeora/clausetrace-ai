import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Pool } from 'pg';
import { createPool } from '../../src/db/pool.js';
import { runMigrations } from '../../src/db/migrate.js';

let pool: Pool;

beforeAll(async () => {
  pool = createPool();
  await runMigrations(pool);
});
afterAll(async () => {
  // Tests share a database with real corpus data in development. Rows left behind
  // here surface as search results titled "t" — which is exactly what a measurement
  // run, or a demo, would show.
  await pool.query('delete from knowledge_docs where id = any($1::uuid[])', [created]);
  await pool.end();
});

describe('knowledge schema', () => {
  it('creates the three retrieval tables', async () => {
    const { rows } = await pool.query(
      `select table_name from information_schema.tables
        where table_name in ('knowledge_docs','knowledge_chunks','doc_entities')`,
    );
    expect(rows.map((r) => r.table_name).sort()).toEqual([
      'doc_entities',
      'knowledge_chunks',
      'knowledge_docs',
    ]);
  });

  it('stores and reads back a 384-dimension vector', async () => {
    const docId = await insertDoc(pool);
    const vector = `[${Array.from({ length: 384 }, (_, i) => (i / 384).toFixed(6)).join(',')}]`;
    await pool.query(
      `insert into knowledge_chunks (doc_id, kind, text, embedding)
       values ($1,'SYMPTOMS',$2,$3::vector)`,
      [docId, 'pool exhausted', vector],
    );
    const { rows } = await pool.query(
      `select vector_dims(embedding) as dims from knowledge_chunks where doc_id = $1`,
      [docId],
    );
    expect(rows[0].dims).toBe(384);
  });

  it('generates the lexical tsvector automatically', async () => {
    const docId = await insertDoc(pool);
    const vector = `[${Array.from({ length: 384 }, () => '0').join(',')}]`;
    await pool.query(
      `insert into knowledge_chunks (doc_id, kind, text, embedding)
       values ($1,'ROOT_CAUSE','connection pool exhaustion after deploy',$2::vector)`,
      [docId, vector],
    );
    const { rows } = await pool.query(
      `select tsv @@ websearch_to_tsquery('english','pool exhaustion') as hit
         from knowledge_chunks where doc_id = $1`,
      [docId],
    );
    expect(rows[0].hit).toBe(true);
  });

  it('cascades chunks and entities when a doc is deleted', async () => {
    const docId = await insertDoc(pool);
    const vector = `[${Array.from({ length: 384 }, () => '0').join(',')}]`;
    await pool.query(
      `insert into knowledge_chunks (doc_id, kind, text, embedding) values ($1,'SYMPTOMS','x',$2::vector)`,
      [docId, vector],
    );
    await pool.query(
      `insert into doc_entities (doc_id, type, canonical_value, idf) values ($1,'ERROR_CODE','ERR_5011',1.0)`,
      [docId],
    );
    await pool.query('delete from knowledge_docs where id = $1', [docId]);
    const chunks = await pool.query('select 1 from knowledge_chunks where doc_id = $1', [docId]);
    const entities = await pool.query('select 1 from doc_entities where doc_id = $1', [docId]);
    expect(chunks.rowCount).toBe(0);
    expect(entities.rowCount).toBe(0);
  });
});

const created: string[] = [];

async function insertDoc(p: Pool): Promise<string> {
  const { rows } = await p.query(
    `insert into knowledge_docs (source, title, symptoms, root_cause, resolution, source_url)
     values ('MINED_PUBLIC','t','s','r','res', 'https://example.test/' || gen_random_uuid())
     returning id`,
  );
  created.push(rows[0].id as string);
  return rows[0].id as string;
}
