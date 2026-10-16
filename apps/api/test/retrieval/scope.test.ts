import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Pool } from 'pg';
import { createPool } from '../../src/db/pool.js';
import { runMigrations } from '../../src/db/migrate.js';
import { createOrg, createMeeting } from '../../src/db/meetings.js';
import { writeDecisionDocs } from '../../src/db/memory.js';
import { search } from '../../src/retrieval/search.js';
import { fakeVector } from '../helpers/seed-corpus.js';

let pool: Pool;
let orgA: string;
let orgB: string;
let meetingA: string;
let meetingB: string;
let current: string;
const embedder = { embed: async (text: string) => fakeVector(text) };
const TEXT = 'we decided to keep sessions in redis with a one hour expiry';

beforeAll(async () => {
  pool = createPool();
  await runMigrations(pool);
  orgA = await createOrg(pool, 'scope-a');
  orgB = await createOrg(pool, 'scope-b');
  meetingA = await createMeeting(pool, { orgId: orgA, title: 'Sessions A', severity: 'SEV-3', type: 'planning' });
  meetingB = await createMeeting(pool, { orgId: orgB, title: 'Sessions B', severity: 'SEV-3', type: 'planning' });
  current = await createMeeting(pool, { orgId: orgA, title: 'Now', severity: 'SEV-3', type: 'planning' });
  for (const [meetingId, orgId] of [
    [meetingA, orgA],
    [meetingB, orgB],
    [current, orgA],
  ] as const) {
    await writeDecisionDocs(pool, {
      meetingId,
      orgId,
      meetingTitle: 'Sessions',
      decisions: [{ text: TEXT, embedding: fakeVector(TEXT) }],
    });
  }
});
afterAll(async () => {
  await pool.query(`delete from knowledge_docs where meeting_id = any($1::uuid[])`, [
    [meetingA, meetingB, current],
  ]);
  await pool.end();
});

const meetingIdsOf = (matches: Array<{ meetingId: string | null }>) =>
  matches.map((m) => m.meetingId);

describe('search scope', () => {
  it('finds a decision as a match, with its meeting and date', async () => {
    const matches = await search(
      { pool, embedder },
      { situationText: TEXT, entities: [], limit: 50, scope: { orgId: orgA, sources: ['DECISION'] } },
    );
    const mine = matches.find((m) => m.meetingId === meetingA);
    expect(mine?.source).toBe('DECISION');
    expect(mine?.resolution).toBe(TEXT);
    expect(Date.parse(mine!.createdAt)).not.toBeNaN();
  });

  it('never returns another team’s memory', async () => {
    const matches = await search(
      { pool, embedder },
      { situationText: TEXT, entities: [], limit: 50, scope: { orgId: orgA } },
    );
    expect(meetingIdsOf(matches)).not.toContain(meetingB);
  });

  it('never returns the meeting’s own memory to itself', async () => {
    const matches = await search(
      { pool, embedder },
      {
        situationText: TEXT,
        entities: [],
        limit: 50,
        scope: { orgId: orgA, excludeMeetingId: current },
      },
    );
    expect(meetingIdsOf(matches)).toContain(meetingA);
    expect(meetingIdsOf(matches)).not.toContain(current);
  });

  it('keeps only the sources the playbook allows', async () => {
    const matches = await search(
      { pool, embedder },
      { situationText: TEXT, entities: [], limit: 50, scope: { orgId: orgA, sources: ['MEETING'] } },
    );
    expect(matches.every((m) => m.source === 'MEETING')).toBe(true);
  });

  it('is unchanged without a scope', async () => {
    const matches = await search(
      { pool, embedder },
      { situationText: TEXT, entities: [], limit: 50 },
    );
    expect(meetingIdsOf(matches)).toEqual(expect.arrayContaining([meetingA, meetingB, current]));
  });
});
