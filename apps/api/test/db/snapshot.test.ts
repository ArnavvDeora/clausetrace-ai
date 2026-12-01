import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import type { Pool } from 'pg';
import { createPool } from '../../src/db/pool.js';
import { runMigrations } from '../../src/db/migrate.js';
import { createOrg, createMeeting, closeMeeting } from '../../src/db/meetings.js';
import { upsertEntities } from '../../src/db/entities.js';
import { insertSegment } from '../../src/db/segments.js';
import { setIncidentState } from '../../src/db/state.js';
import { meetingSnapshot } from '../../src/db/snapshot.js';
import { saveNotes } from '../../src/db/notes.js';
import { saveAgenda, saveBrief } from '../../src/db/briefs.js';
import { writeDecisionDocs } from '../../src/db/memory.js';
import { recordConflict } from '../../src/db/conflicts.js';
import type { ContradictionEvent } from '@clausetrace/shared';

let pool: Pool;
let orgId: string;
let meetingId: string;

beforeAll(async () => {
  pool = createPool();
  await runMigrations(pool);
  orgId = await createOrg(pool, 'snapshot-org');
});
afterAll(async () => {
  await pool.end();
});
beforeEach(async () => {
  meetingId = await createMeeting(pool, { orgId, title: 'Snapshot', severity: 'SEV-1' });
});

async function seedEntity(): Promise<void> {
  // The mention references a real segment row; without one the join drops it.
  await insertSegment(pool, {
    meetingId,
    externalId: 'seg-1',
    speaker: 'Priya',
    text: 'ERR_5011 again',
    isFinal: true,
    ts: '2026-08-09T14:32:10.000Z',
    seq: '300-0',
  });
  await upsertEntities(pool, meetingId, [
    {
      type: 'ERROR_CODE',
      canonicalValue: 'ERR_5011',
      rawValue: 'ERR_5011',
      confidence: 0.9,
      mentions: [{ segmentId: 'seg-1', charStart: 0, charEnd: 8 }],
    },
  ]);
}

describe('meetingSnapshot', () => {
  it('carries the current state as a meeting:state event', async () => {
    await setIncidentState(pool, meetingId, 'MITIGATING', 'priya');
    const snapshot = await meetingSnapshot(pool, meetingId, null);

    expect(snapshot.state).toMatchObject({
      type: 'meeting:state',
      meetingId,
      state: 'MITIGATING',
      actor: 'priya',
    });
  });

  it('carries meeting:closed with closedAt once the meeting is over, and none while live', async () => {
    expect((await meetingSnapshot(pool, meetingId, null)).closed).toBeNull();
    const closed = await closeMeeting(pool, meetingId);
    const snapshot = await meetingSnapshot(pool, meetingId, null);
    expect(snapshot.closed).toMatchObject({ type: 'meeting:closed', meetingId, closedAt: closed!.closedAt });
    expect(snapshot.closed!.seq.startsWith('0-')).toBe(true);
  });

  it('reports DETECTED for a meeting that never transitioned', async () => {
    expect((await meetingSnapshot(pool, meetingId, null)).state?.state).toBe('DETECTED');
  });

  it('carries every active entity with its mentions', async () => {
    await seedEntity();
    const snapshot = await meetingSnapshot(pool, meetingId, null);

    expect(snapshot.entities).toHaveLength(1);
    expect(snapshot.entities[0]).toMatchObject({
      type: 'entity:extracted',
      entityType: 'ERROR_CODE',
      value: 'ERR_5011',
    });
    // Tagged from the stored line, so a reconnect shows what the live view did.
    expect(snapshot.entities[0]?.mentions).toEqual([
      { segmentId: 'seg-1', charStart: 0, charEnd: 8, pos: 'NNP' },
    ]);
  });

  it('hands a reconnecting client the copilot’s current advice', async () => {
    const advice = {
      type: 'recommendations:update' as const,
      meetingId,
      seq: '500-1',
      items: [{ id: 'r-1', kind: 'advice' as const, text: 'Add jitter.', segmentIds: ['seg-1'] }],
    };
    const snapshot = await meetingSnapshot(pool, meetingId, null, [], advice);
    expect(snapshot.recommendations).toEqual(advice);
    expect((await meetingSnapshot(pool, meetingId, null)).recommendations).toBeNull();
  });

  it('gives replayed events a seq that sorts below any live one', async () => {
    // The client tracks lastSeq as the maximum it has seen. A synthetic seq that
    // sorted above a real stream id would poison the next resync: the server would
    // find no segments after it and replay nothing, silently.
    await seedEntity();
    const snapshot = await meetingSnapshot(pool, meetingId, null);
    const live = `${Date.now()}-0`;

    expect(snapshot.state!.seq < live).toBe(true);
    expect(snapshot.entities[0]!.seq < live).toBe(true);
  });

  it('passes through the last match set when one is known', async () => {
    const matches = {
      type: 'match:historical' as const,
      meetingId,
      seq: '5-0',
      queryId: 'q-1',
      matches: [],
    };
    expect((await meetingSnapshot(pool, meetingId, matches)).matches).toBe(matches);
  });

  it('has no matches when none have been broadcast', async () => {
    // Match sets are not persisted, so an api restart loses them. The rail fills
    // again on the next query rather than showing stale context.
    expect((await meetingSnapshot(pool, meetingId, null)).matches).toBeNull();
  });

  it('is empty rather than throwing for an unknown meeting', async () => {
    const snapshot = await meetingSnapshot(
      pool,
      '00000000-0000-0000-0000-000000000000',
      null,
    );
    expect(snapshot).toEqual({
      state: null,
      entities: [],
      matches: null,
      notes: null,
      meetingType: null,
      contradictions: [],
    });
  });
});

describe('meetingSnapshot — notes and type', () => {
  it('carries the latest notes so a reconnecting client is not blank', async () => {
    await saveNotes(pool, meetingId, 3, { decisions: [{ text: 'Use Postgres', segmentIds: ['s1'] }] });
    const snap = await meetingSnapshot(pool, meetingId, null);
    expect(snap.notes).toMatchObject({
      type: 'notes:update',
      meetingId,
      version: 3,
      notes: { decisions: [{ text: 'Use Postgres', segmentIds: ['s1'] }] },
    });
  });

  it('carries the meeting type', async () => {
    const snap = await meetingSnapshot(pool, meetingId, null);
    expect(snap.meetingType).toMatchObject({
      type: 'meeting:type',
      meetingType: 'brainstorm',
      source: 'ai',
    });
  });

  it('has no notes before the first update', async () => {
    expect((await meetingSnapshot(pool, meetingId, null)).notes).toBeNull();
  });
});

describe('meetingSnapshot — agenda and brief', () => {
  it('carries the agenda and the brief, so a late joiner sees both', async () => {
    await saveAgenda(pool, meetingId, [{ text: 'Session store', status: 'discussed', segmentIds: ['s1'] }]);
    await saveBrief(pool, meetingId, {
      topic: 't',
      headline: 'Where we left off',
      points: [],
      openQuestions: [],
      notCovered: [],
      suggestedAgenda: [],
      sources: [],
      generatedBy: 'empty',
    });
    const snap = await meetingSnapshot(pool, meetingId, null);
    expect(snap.agenda).toMatchObject({
      type: 'agenda:update',
      items: [{ text: 'Session store', status: 'discussed', segmentIds: ['s1'] }],
    });
    expect(snap.brief).toMatchObject({ type: 'brief:ready', brief: { headline: 'Where we left off' } });
  });
});

describe('meetingSnapshot — conflicts', () => {
  async function storeConflict(): Promise<string> {
    const earlier = await createMeeting(pool, { orgId, title: 'Earlier', severity: 'SEV-3', type: 'planning' });
    await writeDecisionDocs(pool, {
      meetingId: earlier,
      orgId,
      meetingTitle: 'Earlier',
      decisions: [{ text: 'Keep logs for 90 days', embedding: new Float32Array(384).fill(0.01) }],
    });
    const { rows } = await pool.query(
      "select id from knowledge_docs where meeting_id = $1 and source = 'DECISION'",
      [earlier],
    );
    await recordConflict(pool, {
      orgId,
      meetingId,
      decision: 'Delete logs after 7 days',
      segmentIds: ['s1'],
      relation: 'contradicts',
      reason: 'Earlier it was 90 days.',
      againstDocId: rows[0].id as string,
    });
    return rows[0].id as string;
  }

  it('replays the stored conflicts when this process has none, as after a restart', async () => {
    const docId = await storeConflict();
    const snap = await meetingSnapshot(pool, meetingId, null, []);
    expect(snap.contradictions).toHaveLength(1);
    expect(snap.contradictions[0]).toMatchObject({
      type: 'memory:contradiction',
      meetingId,
      decision: 'Delete logs after 7 days',
      previous: { docId, kind: 'decision' },
    });
    // Below every live stream id, so a resync after it still replays the transcript.
    expect(snap.contradictions[0]!.seq.startsWith('0-')).toBe(true);
  });

  it("prefers the process's own list, which holds cards not yet stored", async () => {
    await storeConflict();
    const live: ContradictionEvent = {
      type: 'memory:contradiction',
      meetingId,
      seq: '1763000000000-0',
      decision: 'Ship on Friday',
      segmentIds: ['s9'],
      relation: 'updates',
      reason: 'Moved from Monday.',
      previous: { docId: 'd1', title: 'Ship Monday', date: '2026-11-01', meetingId: null, kind: 'decision', locator: null, excerpt: null },
    };
    expect((await meetingSnapshot(pool, meetingId, null, [live])).contradictions).toEqual([live]);
  });
});
