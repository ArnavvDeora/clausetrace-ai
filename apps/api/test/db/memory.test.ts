import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Pool } from 'pg';
import { createPool } from '../../src/db/pool.js';
import { runMigrations } from '../../src/db/migrate.js';
import { createOrg, createMeeting } from '../../src/db/meetings.js';
import { writeSummary, readSummary, writeDecisionDocs } from '../../src/db/memory.js';

let pool: Pool;
let orgId: string;
const vec = () => new Float32Array(384).fill(0.01);

beforeAll(async () => {
  pool = createPool();
  await runMigrations(pool);
  orgId = await createOrg(pool, 'memory-org');
});
afterAll(async () => {
  await pool.query(
    "delete from knowledge_docs where org_id = $1 and (source_url like 'decision://%' or source_url like 'meeting://%')",
    [orgId],
  );
  await pool.end();
});

const notes = {
  decisions: [{ text: 'Use Postgres for auth', segmentIds: ['s1'] }],
  action_items: [],
};

describe('writeSummary', () => {
  it('stores the summary and makes it retrievable as a meeting document, once', async () => {
    const meetingId = await createMeeting(pool, {
      orgId,
      title: 'Auth planning',
      severity: 'SEV-3',
      type: 'planning',
    });
    const write = {
      meetingId,
      orgId,
      title: 'Auth planning',
      playbook: 'planning' as const,
      summary: 'The team chose Postgres for auth.',
      notes,
      generatedBy: 'llm' as const,
      chunks: [
        { kind: 'SUMMARY' as const, text: 'The team chose Postgres for auth.', embedding: vec() },
      ],
      entities: [],
    };
    expect(await writeSummary(pool, write)).toEqual({ alreadyWritten: false });
    expect(await writeSummary(pool, write)).toEqual({ alreadyWritten: true });

    expect(await readSummary(pool, meetingId)).toMatchObject({
      playbook: 'planning',
      summary: 'The team chose Postgres for auth.',
      notes,
      generatedBy: 'llm',
    });
    const { rows } = await pool.query(
      `select d.source, d.symptoms, d.resolution, c.kind
         from knowledge_docs d join knowledge_chunks c on c.doc_id = d.id
        where d.source_url = $1`,
      [`meeting://${meetingId}`],
    );
    expect(rows).toEqual([
      {
        source: 'MEETING',
        symptoms: 'The team chose Postgres for auth.',
        resolution: 'Use Postgres for auth',
        kind: 'SUMMARY',
      },
    ]);
  });

  it('reads null for a meeting with no summary', async () => {
    const meetingId = await createMeeting(pool, { orgId, title: 'x', severity: 'SEV-3' });
    expect(await readSummary(pool, meetingId)).toBeNull();
  });
});

describe('writeDecisionDocs', () => {
  it('writes each decision as its own memory, once', async () => {
    const meetingId = await createMeeting(pool, {
      orgId,
      title: 'Auth planning',
      severity: 'SEV-3',
      type: 'planning',
    });
    const decisions = [
      { text: 'Use Postgres for auth', embedding: vec() },
      { text: 'Ship on Friday', embedding: vec() },
    ];
    const write = { meetingId, orgId, meetingTitle: 'Auth planning', decisions };
    expect(await writeDecisionDocs(pool, write)).toBe(2);
    expect(await writeDecisionDocs(pool, write)).toBe(0);
    const { rows } = await pool.query(
      `select d.title, d.source, d.org_id, d.symptoms, c.kind
         from knowledge_docs d join knowledge_chunks c on c.doc_id = d.id
        where d.meeting_id = $1 and d.source = 'DECISION'
        order by d.title`,
      [meetingId],
    );
    expect(rows.map((r) => r.title)).toEqual(['Ship on Friday', 'Use Postgres for auth']);
    expect(rows[0]).toMatchObject({
      source: 'DECISION',
      org_id: orgId,
      symptoms: 'Decided in "Auth planning"',
      kind: 'DECISION',
    });
  });
});
