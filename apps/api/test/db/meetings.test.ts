import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Pool } from 'pg';
import { createPool } from '../../src/db/pool.js';
import { runMigrations } from '../../src/db/migrate.js';
import {
  createOrg,
  ensureOrg,
  createMeeting,
  getMeeting,
  setConsentMessageId,
  closeMeeting,
  setMeetingType,
  listMeetings,
  setTitleIfUnchanged,
} from '../../src/db/meetings.js';
import { writeSummary } from '../../src/db/memory.js';
import { insertSegment } from '../../src/db/segments.js';

let pool: Pool;
let orgId: string;

beforeAll(async () => {
  pool = createPool();
  await runMigrations(pool);
  orgId = await createOrg(pool, 'meetings-org');
});
afterAll(async () => {
  await pool.end();
});

describe('createMeeting', () => {
  it('stores the voice channel id when supplied', async () => {
    const id = await createMeeting(pool, {
      orgId,
      title: 'With channel',
      severity: 'SEV-1',
      channelId: 'chan-42',
    });
    expect((await getMeeting(pool, id))!.channelId).toBe('chan-42');
  });

  it('leaves channelId null when omitted', async () => {
    const id = await createMeeting(pool, { orgId, title: 'No channel', severity: 'SEV-3' });
    expect((await getMeeting(pool, id))!.channelId).toBeNull();
  });

  it('records a type given at creation as chosen by a user', async () => {
    const id = await createMeeting(pool, {
      orgId,
      title: 'Sprint planning',
      severity: 'SEV-3',
      type: 'planning',
    });
    const row = await getMeeting(pool, id);
    expect(row?.type).toBe('planning');
    expect(row?.typeSource).toBe('user');
  });

  it('leaves an untyped meeting as brainstorm for the classifier to decide', async () => {
    const id = await createMeeting(pool, { orgId, title: 'Untitled', severity: 'SEV-3' });
    const row = await getMeeting(pool, id);
    expect(row?.type).toBe('brainstorm');
    expect(row?.typeSource).toBe('ai');
  });

  it('rejects a type no playbook declares', async () => {
    await expect(
      pool.query(`insert into meetings (org_id, title, type) values ($1, 'x', 'retro')`, [orgId]),
    ).rejects.toThrow();
  });
});

describe('setConsentMessageId', () => {
  it('records the consent notice message id', async () => {
    const id = await createMeeting(pool, { orgId, title: 'Consent', severity: 'SEV-2' });
    await setConsentMessageId(pool, id, 'msg-99');
    const { rows } = await pool.query('select consent_message_id from meetings where id=$1', [id]);
    expect(rows[0].consent_message_id).toBe('msg-99');
  });
});

describe('closeMeeting', () => {
  it('resolves the meeting and returns a non-negative mttr', async () => {
    const id = await createMeeting(pool, { orgId, title: 'Close me', severity: 'SEV-1' });
    const result = await closeMeeting(pool, id);
    expect(result).not.toBeNull();
    expect(result!.mttrSeconds).toBeGreaterThanOrEqual(0);

    const row = await getMeeting(pool, id);
    expect(row!.state).toBe('RESOLVED');
    expect(row!.closedAt).not.toBeNull();
  });

  it('returns null when the meeting is already closed', async () => {
    const id = await createMeeting(pool, { orgId, title: 'Twice', severity: 'SEV-1' });
    await closeMeeting(pool, id);
    expect(await closeMeeting(pool, id)).toBeNull();
  });

  it('returns null for an unknown meeting', async () => {
    expect(await closeMeeting(pool, '3f8a1c2e-0000-4000-8000-0000000000cc')).toBeNull();
  });
});

describe('setMeetingType', () => {
  it('lets the classifier set the type until a person has', async () => {
    const id = await createMeeting(pool, { orgId, title: 't', severity: 'SEV-3' });
    expect(await setMeetingType(pool, id, 'planning', 'ai', 0.8)).toBe(true);
    expect(await setMeetingType(pool, id, 'standup', 'user', null)).toBe(true);
    expect(await setMeetingType(pool, id, 'incident', 'ai', 0.99)).toBe(false);
    const row = await getMeeting(pool, id);
    expect([row?.type, row?.typeSource]).toEqual(['standup', 'user']);
  });
});

describe('ensureOrg', () => {
  it('returns the same org for the same name, so every run of a demo is one team', async () => {
    const name = `ensure-${Date.now()}`;
    const first = await ensureOrg(pool, name);
    expect(await ensureOrg(pool, name)).toBe(first);
    expect(await ensureOrg(pool, `${name}-other`)).not.toBe(first);
  });
});

describe('listMeetings', () => {
  it('lists the org’s meetings newest first, with the first sentence of each summary', async () => {
    const org = await createOrg(pool, 'list-org');
    const older = await createMeeting(pool, { orgId: org, title: 'Auth planning', severity: 'SEV-3', type: 'planning' });
    await writeSummary(pool, {
      meetingId: older,
      orgId: org,
      title: 'Auth planning',
      playbook: 'planning',
      summary: 'Sessions live in Redis. Dev writes the store.',
      notes: {},
      generatedBy: 'llm',
      chunks: [],
      entities: [],
    });
    const newer = await createMeeting(pool, { orgId: org, title: 'Standup', severity: 'SEV-3' });

    const list = await listMeetings(pool, org);
    expect(list.map((m) => m.id)).toEqual([newer, older]);
    expect(list[1]).toMatchObject({ title: 'Auth planning', type: 'planning', summary: 'Sessions live in Redis.' });
    expect(list[0]!.summary).toBeNull();
    expect(list[0]).toMatchObject({ decisions: 0, actionItems: 0, conflicts: 0 });
    await pool.query('delete from knowledge_docs where org_id = $1', [org]);
  });

  it('counts what each meeting decided and left to do', async () => {
    const org = await createOrg(pool, 'list-counts-org');
    const id = await createMeeting(pool, { orgId: org, title: 'Retention', severity: 'SEV-3', type: 'planning' });
    await pool.query(
      `insert into decisions (org_id, meeting_id, text) values ($1, $2, 'Keep logs 7 days'), ($1, $2, 'Cap retries at 3')`,
      [org, id],
    );
    await pool.query(`insert into tasks (org_id, meeting_id, title, source) values ($1, $2, 'Patch retry.ts', 'meeting')`, [org, id]);
    const [item] = await listMeetings(pool, org);
    expect(item).toMatchObject({ decisions: 2, actionItems: 1, conflicts: 0, speakers: [] });
  });

  it('names who spoke, in the order they first did', async () => {
    const org = await createOrg(pool, 'list-speakers-org');
    const id = await createMeeting(pool, { orgId: org, title: 'Standup', severity: 'SEV-3', type: 'standup' });
    const line = (externalId: string, speaker: string, ts: string, isFinal = true) =>
      insertSegment(pool, { meetingId: id, externalId, speaker, text: 'hi', isFinal, ts, seq: ts });
    await line('s1', 'Maya', '2026-11-20T10:00:01.000Z');
    await line('s2', 'Arjun', '2026-11-20T10:00:02.000Z');
    await line('s3', 'Maya', '2026-11-20T10:00:03.000Z');
    await line('s4', 'Ghost', '2026-11-20T10:00:04.000Z', false);
    const [item] = await listMeetings(pool, org);
    expect(item!.speakers).toEqual(['Maya', 'Arjun']);
  });
});

describe('setTitleIfUnchanged', () => {
  it('sets the title only while it is still the one the caller saw', async () => {
    const id = await createMeeting(pool, { orgId, title: 'Google Meet meeting', severity: 'SEV-3' });
    expect(await setTitleIfUnchanged(pool, id, 'Google Meet meeting', 'Sprint planning')).toBe(true);
    expect(await setTitleIfUnchanged(pool, id, 'Google Meet meeting', 'Other')).toBe(false);
    expect((await getMeeting(pool, id))!.title).toBe('Sprint planning');
  });
});
