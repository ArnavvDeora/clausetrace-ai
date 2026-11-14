import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import type { Pool } from 'pg';
import type { ServerEvent } from '@clausetrace/shared';
import { TemplateGenerator } from '@clausetrace/nlp';
import { loadEmbedder } from '@clausetrace/embed';
import { createPool } from '../../src/db/pool.js';
import { runMigrations } from '../../src/db/migrate.js';
import { createOrg, createMeeting, closeMeeting } from '../../src/db/meetings.js';
import { insertSegment } from '../../src/db/segments.js';
import { runClosure } from '../../src/pipeline/closure.js';
import { search } from '../../src/retrieval/search.js';
import { saveNotes } from '../../src/db/notes.js';
import { readSummary } from '../../src/db/memory.js';
import type { SearchRequest } from '../../src/retrieval/search.js';

let pool: Pool;
let orgId: string;
let meetingId: string;
let emitted: ServerEvent[];
let embedder: Awaited<ReturnType<typeof loadEmbedder>>;

beforeAll(async () => {
  pool = createPool();
  await runMigrations(pool);
  orgId = await createOrg(pool, 'closure-pipeline-org');
  embedder = await loadEmbedder();
}, 120000);
afterAll(async () => {
  // Only this file's documents: other files run in parallel and assert on theirs.
  await pool.query('delete from knowledge_docs where org_id = $1', [orgId]);
  await pool.end();
});
beforeEach(async () => {
  emitted = [];
  meetingId = await createMeeting(pool, {
    orgId,
    title: 'Checkout failures — payment-svc',
    severity: 'SEV-1',
    type: 'incident',
  });
  await insertSegment(pool, {
    meetingId,
    externalId: 'c-1',
    speaker: 'Priya',
    text: 'checkout is down, payment-svc is throwing ERR_5011 and the pool is exhausted',
    isFinal: true,
    ts: new Date().toISOString(),
    seq: '1-0',
  });
  await closeMeeting(pool, meetingId);
});

const deps = () => ({
  pool,
  embedder,
  generator: new TemplateGenerator(),
  llm: null,
  search: async () => [],
  emit: (event: ServerEvent) => emitted.push(event),
});

describe('runClosure', () => {
  it('writes a post-mortem even with no model available', async () => {
    await runClosure(deps(), meetingId);
    const { rows } = await pool.query('select generated_by from postmortems where meeting_id=$1', [
      meetingId,
    ]);
    expect(rows[0].generated_by).toBe('template_fallback');
  }, 60000);

  it("searches only this team's memory for similar incidents, never this meeting or documents", async () => {
    const requests: SearchRequest[] = [];
    await runClosure({ ...deps(), search: async (req: SearchRequest) => { requests.push(req); return []; } }, meetingId);
    expect(requests).toHaveLength(1);
    expect(requests[0].scope).toEqual({
      orgId,
      excludeMeetingId: meetingId,
      sources: ['MINED_PUBLIC', 'SYNTHETIC', 'AUTHORED', 'MEETING', 'DECISION'],
    });
  }, 60000);

  it('announces that the post-mortem is ready', async () => {
    await runClosure(deps(), meetingId);
    const ready = emitted.find((e) => e.type === 'postmortem:ready');
    expect(ready).toBeDefined();
  }, 60000);

  it('makes the closed meeting retrievable by a later search', async () => {
    // Acceptance criterion 6, and the reason the corpus compounds. If the write-back
    // ever breaks, this is the test that says so.
    await runClosure(deps(), meetingId);

    const matches = await search(
      { pool, embedder },
      {
        situationText: 'checkout is down and payment-svc connections are exhausted',
        entities: [{ type: 'ERROR_CODE', canonicalValue: 'ERR_5011' }],
        limit: 20,
      },
    );

    expect(matches.some((m) => m.sourceUrl === `meeting://${meetingId}`)).toBe(true);
  }, 60000);

  it('is safe to run twice, because the job stream is at-least-once', async () => {
    await runClosure(deps(), meetingId);
    await runClosure(deps(), meetingId);
    const { rows } = await pool.query(
      'select count(*)::int as n from postmortems where meeting_id=$1',
      [meetingId],
    );
    expect(rows[0].n).toBe(1);
  }, 60000);

  it('does nothing for a meeting that does not exist', async () => {
    await expect(runClosure(deps(), '3f8a1c2e-0000-4000-8000-0000000000ff')).resolves.toBeUndefined();
  }, 30000);
});

describe('runClosure — meetings that are not incidents', () => {
  let planningId: string;

  beforeEach(async () => {
    planningId = await createMeeting(pool, {
      orgId,
      title: 'Auth planning',
      severity: 'SEV-3',
      type: 'planning',
    });
    await insertSegment(pool, {
      meetingId: planningId,
      externalId: 'p-1',
      speaker: 'Priya',
      text: 'we will use postgres for auth',
      isFinal: true,
      ts: new Date().toISOString(),
      seq: '1-0',
    });
    await saveNotes(pool, planningId, 1, {
      decisions: [{ text: 'Use Postgres for auth', segmentIds: ['p-1'] }],
      action_items: [],
      open_questions: [],
      discussion: [],
    });
    await closeMeeting(pool, planningId);
  });

  it('writes a summary instead of a post-mortem, and says so', async () => {
    await runClosure(deps(), planningId);
    expect(await readSummary(pool, planningId)).toMatchObject({
      playbook: 'planning',
      generatedBy: 'template_fallback',
    });
    const pm = await pool.query('select 1 from postmortems where meeting_id = $1', [planningId]);
    expect(pm.rowCount).toBe(0);
    expect(emitted.some((e) => e.type === 'summary:ready' && e.meetingId === planningId)).toBe(
      true,
    );
  }, 60000);

  it('writes each decision as its own memory', async () => {
    await runClosure(deps(), planningId);
    const { rows } = await pool.query(
      `select title from knowledge_docs where meeting_id = $1 and source = 'DECISION'`,
      [planningId],
    );
    expect(rows.map((r) => r.title)).toEqual(['Use Postgres for auth']);
  }, 60000);
});

describe('runClosure — decisions in an incident', () => {
  it('writes an incident’s decisions to memory too', async () => {
    await saveNotes(pool, meetingId, 1, {
      decisions: [{ text: 'Roll back payment-svc', segmentIds: ['c-1'] }],
    });
    await runClosure(deps(), meetingId);
    const { rows } = await pool.query(
      `select title from knowledge_docs where meeting_id = $1 and source = 'DECISION'`,
      [meetingId],
    );
    expect(rows.map((r) => r.title)).toEqual(['Roll back payment-svc']);
  }, 60000);
});
