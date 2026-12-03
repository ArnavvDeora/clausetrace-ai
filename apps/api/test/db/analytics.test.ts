import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Pool } from 'pg';
import { randomUUID } from 'node:crypto';
import { createPool } from '../../src/db/pool.js';
import { runMigrations } from '../../src/db/migrate.js';
import { createOrg, createMeeting, closeMeeting } from '../../src/db/meetings.js';
import { insertSegment } from '../../src/db/segments.js';
import { saveNotes, saveOutcomes } from '../../src/db/notes.js';
import { upsertEntities } from '../../src/db/entities.js';
import { saveAgenda } from '../../src/db/briefs.js';
import { readTeamAnalytics, readMeetingAnalytics } from '../../src/db/analytics.js';

let pool: Pool;
let orgA: string;
let orgB: string;
let orgC: string;
let planning: string;
let standup: string;

async function line(
  meetingId: string,
  n: number,
  speaker: string | null,
  text: string,
  isFinal = true,
): Promise<void> {
  await insertSegment(pool, {
    meetingId,
    externalId: `seg-${n}`,
    speaker,
    text,
    isFinal,
    ts: new Date().toISOString(),
    seq: `${n}-0`,
  });
}

const ship = {
  type: 'ERROR_CODE' as const,
  canonicalValue: 'ERR_9001',
  rawValue: 'ERR_9001',
  confidence: 0.9,
  mentions: [],
};

beforeAll(async () => {
  pool = createPool();
  await runMigrations(pool);
  orgA = await createOrg(pool, `analytics-a-${randomUUID()}`);
  orgB = await createOrg(pool, `analytics-b-${randomUUID()}`);
  orgC = await createOrg(pool, `analytics-c-${randomUUID()}`);

  planning = await createMeeting(pool, { orgId: orgA, title: 'Planning', severity: 'SEV-3', type: 'planning' });
  standup = await createMeeting(pool, { orgId: orgA, title: 'Standup', severity: 'SEV-3', type: 'standup' });
  await line(planning, 1, 'Priya', 'one two three four');
  await line(planning, 2, 'Sam', 'five six');
  await line(planning, 3, 'Priya', 'interim words that must not count', false);
  await line(standup, 1, 'Priya', 'a b');
  await saveNotes(pool, planning, 1, {
    decisions: [{ text: 'Ship it', segmentIds: ['seg-1'] }],
    action_items: [
      { text: 'Write docs', segmentIds: ['seg-2'], owner: 'Sam' },
      { text: 'Cut release', segmentIds: ['seg-2'] },
    ],
  });
  await saveOutcomes(pool, planning);
  await upsertEntities(pool, planning, [ship]);
  await upsertEntities(pool, standup, [ship]);
  await closeMeeting(pool, planning);

  const other = await createMeeting(pool, { orgId: orgB, title: 'Other', severity: 'SEV-3', type: 'planning' });
  await line(other, 1, 'Zed', 'words from another organisation');
});

afterAll(async () => {
  for (const org of [orgA, orgB, orgC]) {
    await pool.query('delete from meetings where org_id = $1', [org]);
    await pool.query('delete from orgs where id = $1', [org]);
  }
  await pool.end();
});

describe('readTeamAnalytics', () => {
  it('counts only this org, and only final lines', async () => {
    const a = await readTeamAnalytics(pool, orgA, 30);
    expect(a.days).toBe(30);
    expect(a.totals.meetings).toBe(2);
    expect(a.totals.decisions).toBe(1);
    expect(a.totals.actionItems).toEqual({ total: 2, open: 2, done: 0, overdue: 0 });
    expect(a.completionRate).toBe(0);

    expect(a.speakers.map((s) => s.speaker)).toEqual(['Priya', 'Sam']);
    expect(a.speakers[0]).toMatchObject({ words: 6, share: 0.75, meetings: 2 });
    expect(a.speakers[1]).toMatchObject({ words: 2, share: 0.25, meetings: 1 });
    expect(a.speakers.some((s) => s.speaker === 'Zed')).toBe(false);

    const p = a.meetings.find((m) => m.id === planning);
    expect(p).toMatchObject({ speakers: 2, decisions: 1, actionItems: 2, topSpeakerShare: 4 / 6 });
  });

  it('lists a topic named in two meetings, and types most common first', async () => {
    const a = await readTeamAnalytics(pool, orgA, 30);
    expect(a.topics).toContainEqual({ type: 'ERROR_CODE', value: 'ERR_9001', meetings: 2 });
    expect(a.byType).toEqual([
      { type: 'planning', meetings: 1 },
      { type: 'standup', meetings: 1 },
    ]);
  });

  it('covers the window week by week with this week non-zero', async () => {
    const a = await readTeamAnalytics(pool, orgA, 30);
    expect(a.byWeek.length).toBeGreaterThanOrEqual(4);
    expect(a.byWeek.at(-1)?.meetings).toBe(2);
    expect(a.byWeek.at(-1)?.decisions).toBe(1);
    expect(a.to >= a.from).toBe(true);
    expect(a.byWeek.reduce((sum, w) => sum + w.meetings, 0)).toBe(a.totals.meetings);
  });
});

describe('readMeetingAnalytics', () => {
  it('summarises one meeting, with agenda counts when there is an agenda', async () => {
    await saveAgenda(pool, planning, [
      { text: 'a', status: 'decided', segmentIds: [] },
      { text: 'b', status: 'pending', segmentIds: [] },
      { text: 'c', status: 'pending', segmentIds: [] },
    ]);
    const m = await readMeetingAnalytics(pool, planning);
    expect(m).toMatchObject({
      meetingId: planning,
      decisions: 1,
      conflicts: 0,
      actionItems: { total: 2, open: 2, done: 0 },
      agenda: { total: 3, pending: 2, discussed: 0, decided: 1 },
    });
    expect(m?.speakers).toEqual([
      { speaker: 'Priya', words: 4, share: 4 / 6, lines: 1 },
      { speaker: 'Sam', words: 2, share: 2 / 6, lines: 1 },
    ]);
  });

  it('has a null agenda when none was set', async () => {
    expect((await readMeetingAnalytics(pool, standup))?.agenda).toBeNull();
  });

  it('returns null for an unknown or malformed id', async () => {
    expect(await readMeetingAnalytics(pool, randomUUID())).toBeNull();
    expect(await readMeetingAnalytics(pool, 'not-a-uuid')).toBeNull();
  });
});

describe('word counting, action items and the window', () => {
  let recent: string;

  beforeAll(async () => {
    recent = await createMeeting(pool, { orgId: orgC, title: 'Recent', severity: 'SEV-3', type: 'planning' });
    await line(recent, 1, null, 'ghost words');
    await line(recent, 2, 'Priya', String.fromCharCode(10, 9, 32));
    await line(recent, 3, 'Priya', `hello${String.fromCharCode(10)}`);
    await saveNotes(pool, recent, 1, {
      action_items: [
        { text: 'Done one', segmentIds: ['seg-1'] },
        { text: 'Late one', segmentIds: ['seg-1'] },
        { text: 'Fresh one', segmentIds: ['seg-1'] },
      ],
    });
    await saveOutcomes(pool, recent);
    await pool.query("update tasks set status = 'done' where meeting_id = $1 and title = 'Done one'", [recent]);
    await pool.query("update tasks set due_date = current_date - 3 where meeting_id = $1 and title = 'Late one'", [recent]);

    const yesterday = await createMeeting(pool, { orgId: orgC, title: 'Yesterday', severity: 'SEV-3' });
    await pool.query("update meetings set created_at = now() - interval '1 day' where id = $1", [yesterday]);
    const old = await createMeeting(pool, { orgId: orgC, title: 'Old', severity: 'SEV-3' });
    await pool.query("update meetings set created_at = now() - interval '40 days' where id = $1", [old]);
  });

  it('counts real tokens, not whitespace, and names a missing speaker Unknown', async () => {
    const a = await readTeamAnalytics(pool, orgC, 30);
    expect(a.speakers.map((s) => [s.speaker, s.words])).toEqual([
      ['Unknown', 2],
      ['Priya', 1],
    ]);
    const m = await readMeetingAnalytics(pool, recent);
    expect(m?.speakers.map((s) => [s.speaker, s.words, s.lines])).toEqual([
      ['Unknown', 2, 1],
      ['Priya', 1, 1],
    ]);
  });

  it('counts done and overdue action items', async () => {
    const a = await readTeamAnalytics(pool, orgC, 30);
    expect(a.totals.actionItems).toEqual({ total: 3, open: 2, done: 1, overdue: 1 });
    expect(a.completionRate).toBeCloseTo(1 / 3);
  });

  it('counts done and overdue from tasks: in progress is open, manual tasks count, done is never overdue', async () => {
    const org = await createOrg(pool, `analytics-tasks-${randomUUID()}`);
    await createMeeting(pool, { orgId: org, title: 'Any', severity: 'SEV-3' });
    await pool.query(
      `insert into tasks (org_id, title, status, due_date, source) values
         ($1, 'a', 'in_progress', current_date - 1, 'manual'),
         ($1, 'b', 'done', current_date - 5, 'manual'),
         ($1, 'c', 'open', null, 'manual')`,
      [org],
    );
    const a = await readTeamAnalytics(pool, org, 30);
    expect(a.totals.actionItems).toEqual({ total: 3, open: 2, done: 1, overdue: 1 });
  });

  it('only includes meetings inside the window, and byWeek sums to the total', async () => {
    const titles = async (days: number): Promise<string[]> =>
      (await readTeamAnalytics(pool, orgC, days)).meetings.map((m) => m.title).sort();
    expect(await titles(1)).toEqual(['Recent']);
    expect(await titles(30)).toEqual(['Recent', 'Yesterday']);
    expect(await titles(90)).toEqual(['Old', 'Recent', 'Yesterday']);
    for (const days of [1, 30, 90]) {
      const a = await readTeamAnalytics(pool, orgC, days);
      expect(a.byWeek.reduce((sum, w) => sum + w.meetings, 0)).toBe(a.totals.meetings);
    }
  });
});

describe('readTeamAnalytics — minutes and per-speaker meetings', () => {
  let orgD: string;
  beforeAll(async () => {
    orgD = await createOrg(pool, `analytics-d-${randomUUID()}`);
    // Closed after half an hour.
    const closed = await createMeeting(pool, { orgId: orgD, title: 'Closed', severity: 'SEV-3' });
    await line(closed, 1, 'Priya', 'We shipped it.');
    await closeMeeting(pool, closed);
    await pool.query("update meetings set created_at = closed_at - interval '30 minutes' where id = $1", [closed]);
    // Still open: its length is up to its last final line, ten minutes in.
    const open = await createMeeting(pool, { orgId: orgD, title: 'Open', severity: 'SEV-3' });
    await line(open, 1, 'Dev', 'Still talking.');
    await pool.query(
      "update transcript_segments set ts = (select created_at from meetings where id = $1) + interval '10 minutes' where meeting_id = $1",
      [open],
    );
    // Priya is in the open meeting too, but only with a blank line: that is not taking part.
    await line(open, 2, 'Priya', '  \t ');
  });
  afterAll(async () => {
    await pool.query('delete from meetings where org_id = $1', [orgD]);
    await pool.query('delete from orgs where id = $1', [orgD]);
  });

  it('measures a closed meeting to its close and an open one to its last line', async () => {
    const a = await readTeamAnalytics(pool, orgD, 30);
    const minutes = Object.fromEntries(a.meetings.map((m) => [m.title, m.minutes]));
    expect(minutes).toEqual({ Closed: 30, Open: 10 });
    expect(a.totals.minutes).toBe(40);
  });

  it('counts a speaker only in meetings where they said something', async () => {
    const a = await readTeamAnalytics(pool, orgD, 30);
    expect(a.speakers.find((s) => s.speaker === 'Priya')?.meetings).toBe(1);
  });
});
