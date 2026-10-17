import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Pool } from 'pg';
import type { Brief } from '@clausetrace/shared';
import { createPool } from '../../src/db/pool.js';
import { runMigrations } from '../../src/db/migrate.js';
import { createOrg, createMeeting, closeMeeting } from '../../src/db/meetings.js';
import { saveNotes } from '../../src/db/notes.js';
import { writeSummary } from '../../src/db/memory.js';
import {
  briefMaterial,
  readAgenda,
  readBrief,
  saveAgenda,
  saveBrief,
} from '../../src/db/briefs.js';

let pool: Pool;
let orgId: string;

beforeAll(async () => {
  pool = createPool();
  await runMigrations(pool);
  orgId = await createOrg(pool, 'briefs-org');
});
afterAll(async () => {
  await pool.end();
});

const meeting = (title: string) =>
  createMeeting(pool, { orgId, title, severity: 'SEV-3', type: 'planning' });

const brief: Brief = {
  topic: 'sessions',
  headline: 'Sessions live in Redis',
  points: [{ text: 'Redis, one hour', sources: [1] }],
  openQuestions: [],
  notCovered: [],
  suggestedAgenda: ['Refresh tokens'],
  sources: [{ n: 1, kind: 'summary', title: 'Auth planning', date: '2026-10-17', meetingId: null }],
  generatedBy: 'llm',
};

describe('briefs', () => {
  it('keeps one brief per meeting, the latest one winning', async () => {
    const id = await meeting('Brief storage');
    expect(await readBrief(pool, id)).toBeNull();
    await saveBrief(pool, id, brief);
    await saveBrief(pool, id, { ...brief, headline: 'Updated' });
    expect((await readBrief(pool, id))?.headline).toBe('Updated');
  });
});

describe('agenda', () => {
  it('is empty until someone sets one, then round-trips', async () => {
    const id = await meeting('Agenda storage');
    expect(await readAgenda(pool, id)).toEqual([]);
    const items = [{ text: 'Session store', status: 'discussed' as const, segmentIds: ['s1'] }];
    await saveAgenda(pool, id, items);
    expect(await readAgenda(pool, id)).toEqual(items);
  });
});

describe('brief material', () => {
  it('gathers recent summaries, unanswered questions and uncovered agenda items', async () => {
    const earlier = await meeting('Auth service planning');
    await writeSummary(pool, {
      meetingId: earlier,
      orgId,
      title: 'Auth service planning',
      chunks: [],
      entities: [],
      playbook: 'planning',
      summary: 'Sessions go in Redis with a one hour expiry.',
      notes: {},
      generatedBy: 'llm',
    });
    await saveNotes(pool, earlier, 1, {
      open_questions: [{ text: 'Do we need refresh tokens?', segmentIds: ['p9'] }],
    });
    await saveAgenda(pool, earlier, [
      { text: 'Session store', status: 'decided', segmentIds: ['p2'] },
      { text: 'Rate limits for login', status: 'pending', segmentIds: [] },
    ]);
    await closeMeeting(pool, earlier);
    const current = await meeting('Login rework');

    const m = await briefMaterial(pool, orgId, { excludeMeetingId: current });

    expect(m.summaries.map((s) => s.title)).toContain('Auth service planning');
    expect(m.summaries.find((s) => s.title === 'Auth service planning')?.summary).toContain('Redis');
    expect(m.openQuestions).toContainEqual(
      expect.objectContaining({ text: 'Do we need refresh tokens?', title: 'Auth service planning' }),
    );
    expect(m.notCovered.map((a) => a.text)).toEqual(['Rate limits for login']);
  });

  it('never includes the meeting being briefed', async () => {
    const self = await meeting('Self');
    await writeSummary(pool, {
      meetingId: self,
      orgId,
      title: 'Self',
      chunks: [],
      entities: [],
      playbook: 'planning',
      summary: 'Should not appear.',
      notes: {},
      generatedBy: 'llm',
    });
    const m = await briefMaterial(pool, orgId, { excludeMeetingId: self });
    expect(m.summaries.map((s) => s.title)).not.toContain('Self');
  });
});
