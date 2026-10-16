import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import type { Pool } from 'pg';
import type { Postmortem } from '@clausetrace/nlp';
import { createPool } from '../../src/db/pool.js';
import { runMigrations } from '../../src/db/migrate.js';
import { createOrg, createMeeting } from '../../src/db/meetings.js';
import { writeClosure, meetingSourceUrl } from '../../src/db/postmortems.js';

let pool: Pool;
let orgId: string;
let meetingId: string;

const postmortem: Postmortem = {
  summary: 'Checkout failed for thirty two minutes.',
  symptoms: 'checkout-api returned ERR_5011 and latency climbed',
  rootCause: 'a deploy halved the connection pool',
  resolution: 'the deploy was rolled back and the ceiling raised',
  timeline: [{ ts: '14:32', text: 'alerts fired' }],
  actionItems: ['Add a pool-size check to the deploy pipeline.'],
  affectedServices: ['checkout-api'],
};

const vector = (seed: number): Float32Array =>
  Float32Array.from({ length: 384 }, (_, i) => ((i + seed) % 13) / 13);

function write(over: Partial<Parameters<typeof writeClosure>[1]> = {}) {
  return writeClosure(pool, {
    meetingId,
    orgId,
    title: 'Checkout failures',
    postmortem,
    generatedBy: 'llm',
    chunks: [
      { kind: 'SYMPTOMS', text: postmortem.symptoms, embedding: vector(1) },
      { kind: 'ROOT_CAUSE', text: postmortem.rootCause, embedding: vector(2) },
      { kind: 'RESOLUTION', text: postmortem.resolution, embedding: vector(3) },
    ],
    entities: [{ type: 'ERROR_CODE', canonicalValue: 'ERR_5011' }],
    ...over,
  });
}

beforeAll(async () => {
  pool = createPool();
  await runMigrations(pool);
  orgId = await createOrg(pool, 'closure-org');
});
afterAll(async () => {
  // Only this file's documents: other files run in parallel and assert on theirs.
  await pool.query('delete from knowledge_docs where org_id = $1', [orgId]);
  await pool.end();
});
beforeEach(async () => {
  meetingId = await createMeeting(pool, { orgId, title: 'Closure', severity: 'SEV-1' });
});

describe('writeClosure', () => {
  it('stores the post-mortem', async () => {
    const { postmortemId } = await write();
    const { rows } = await pool.query(
      'select symptoms, generated_by from postmortems where id=$1',
      [postmortemId],
    );
    expect(rows[0].symptoms).toBe(postmortem.symptoms);
    expect(rows[0].generated_by).toBe('llm');
  });

  it('writes a MEETING knowledge document in the same call', async () => {
    const { docId } = await write();
    const { rows } = await pool.query(
      'select source, symptoms, resolution, source_url from knowledge_docs where id=$1',
      [docId],
    );
    expect(rows[0].source).toBe('MEETING');
    expect(rows[0].symptoms).toBe(postmortem.symptoms);
    expect(rows[0].resolution).toBe(postmortem.resolution);
    expect(rows[0].source_url).toBe(meetingSourceUrl(meetingId));
  });

  it('keeps the meeting document private to its organisation', async () => {
    // The mined corpus is globally readable at org_id IS NULL; a meeting-derived
    // document must not be.
    const { docId } = await write();
    const { rows } = await pool.query('select org_id from knowledge_docs where id=$1', [docId]);
    expect(rows[0].org_id).toBe(orgId);
  });

  it('stores the chunks with their embeddings', async () => {
    const { docId } = await write();
    const { rows } = await pool.query(
      'select count(*)::int as n from knowledge_chunks where doc_id=$1',
      [docId],
    );
    expect(rows[0].n).toBe(3);
  });

  it('stores the entities and gives them an idf', async () => {
    const { docId } = await write();
    const { rows } = await pool.query(
      'select canonical_value, idf from doc_entities where doc_id=$1',
      [docId],
    );
    expect(rows[0].canonical_value).toBe('ERR_5011');
    expect(Number(rows[0].idf)).toBeGreaterThan(0);
  });

  it('is idempotent: a redelivered job writes one post-mortem, not two', async () => {
    const first = await write();
    const second = await write();
    expect(second.alreadyWritten).toBe(true);
    expect(second.postmortemId).toBe(first.postmortemId);
    const { rows } = await pool.query(
      'select count(*)::int as n from postmortems where meeting_id=$1',
      [meetingId],
    );
    expect(rows[0].n).toBe(1);
  });

  it('does not duplicate the knowledge document on redelivery either', async () => {
    await write();
    await write();
    const { rows } = await pool.query(
      'select count(*)::int as n from knowledge_docs where source_url=$1',
      [meetingSourceUrl(meetingId)],
    );
    expect(rows[0].n).toBe(1);
  });

  it('writes nothing at all when part of the write fails', async () => {
    // A post-mortem that exists but cannot be retrieved is the state worth
    // preventing, so the whole thing is one transaction.
    await expect(
      write({ chunks: [{ kind: 'SYMPTOMS', text: 'x', embedding: Float32Array.from([1, 2, 3]) }] }),
    ).rejects.toThrow();

    const { rows } = await pool.query(
      'select count(*)::int as n from postmortems where meeting_id=$1',
      [meetingId],
    );
    expect(rows[0].n).toBe(0);
  });
});
