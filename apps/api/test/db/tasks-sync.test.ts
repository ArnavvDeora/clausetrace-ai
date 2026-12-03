import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Pool } from 'pg';
import type { NoteBullet } from '@clausetrace/shared';
import { createPool } from '../../src/db/pool.js';
import { runMigrations } from '../../src/db/migrate.js';
import { createOrg, createMeeting } from '../../src/db/meetings.js';
import { ensureTask, listTasks, setTaskIssue, syncEvents, syncMeetingTasks, updateTask } from '../../src/db/tasks.js';
import { makeMember } from '../helpers/accounts.js';

let pool: Pool;
let orgId: string;
let mira: string;

beforeAll(async () => {
  pool = createPool();
  await runMigrations(pool);
  orgId = await createOrg(pool, 'tasks-sync');
  mira = (await makeMember(pool, orgId, 'member', { name: 'Mira Mate' })).userId;
});
afterAll(async () => {
  await pool.end();
});

const meeting = () => createMeeting(pool, { orgId, title: 'Sync', severity: 'SEV-3' });
const b = (text: string, segmentIds: string[], owner: string | null = null, due?: NoteBullet['due']): NoteBullet => ({
  text, segmentIds, owner, ...(due ? { due } : {}),
});

describe('syncMeetingTasks', () => {
  it('creates one task per bullet, assigned when the owner matches, with the due date said', async () => {
    const m = await meeting();
    const sync = await syncMeetingTasks(pool, m, [
      b('Mira to draft the rollout checklist', ['s1'], 'mira', { phrase: 'by Friday', date: '2026-12-05' }),
      b('Ask legal about the DPA', ['s2'], 'Somebody Else'),
    ], { final: false });
    expect(sync).toMatchObject({ orgId, meetingId: m, created: 2, deleted: [] });
    const tasks = await listTasks(pool, orgId, { meetingId: m });
    expect(tasks.map((t) => [t.title, t.assigneeUserId, t.ownerText, t.dueDate, t.duePhrase, t.source])).toEqual([
      ['Mira to draft the rollout checklist', mira, 'mira', '2026-12-05', 'by Friday', 'meeting'],
      ['Ask legal about the DPA', null, 'Somebody Else', null, null, 'meeting'],
    ]);
  });

  it('keeps a reworded bullet on the same task and updates its wording', async () => {
    const m = await meeting();
    await syncMeetingTasks(pool, m, [b('Mira to draft the rollout checklist', ['s1'], 'Mira')], { final: false });
    const [before] = await listTasks(pool, orgId, { meetingId: m });
    const sync = await syncMeetingTasks(pool, m, [b('Draft the rollout checklist for the launch', ['s1', 's4'], 'mira mate')], { final: false });
    const after = await listTasks(pool, orgId, { meetingId: m });
    expect(after).toHaveLength(1);
    expect(after[0]).toMatchObject({ id: before!.id, title: 'Draft the rollout checklist for the launch', notesText: 'Draft the rollout checklist for the launch', assigneeUserId: mira });
    expect([...after[0]!.segmentIds].sort()).toEqual(['s1', 's4']);
    expect(sync.created).toBe(0);
    expect(sync.upserted).toEqual([before!.id]);
  });

  it('never overwrites title, assignee, due date or status once a person edited the task', async () => {
    const m = await meeting();
    await syncMeetingTasks(pool, m, [b('Write the runbook', ['s1'], null)], { final: false });
    const [t] = await listTasks(pool, orgId, { meetingId: m });
    await updateTask(pool, orgId, t!.id, { title: 'Runbook v2', assigneeUserId: mira, dueDate: '2026-12-24', status: 'in_progress' });
    await syncMeetingTasks(pool, m, [b('Write the runbook', ['s1', 's2'], 'Somebody', { phrase: 'tomorrow', date: '2026-12-04' })], { final: true });
    const [after] = await listTasks(pool, orgId, { meetingId: m });
    expect(after).toMatchObject({ id: t!.id, title: 'Runbook v2', assigneeUserId: mira, dueDate: '2026-12-24', status: 'in_progress', editedByUser: true });
    expect([...after!.segmentIds].sort()).toEqual(['s1', 's2']);
  });

  it('keeps the same key, and so the same task, when the same close runs twice', async () => {
    const m = await meeting();
    const bullets = [b('Fix the 502 on checkout', ['s1'], 'Mira')];
    await syncMeetingTasks(pool, m, bullets, { final: true });
    const again = await syncMeetingTasks(pool, m, bullets, { final: true });
    expect(again.created).toBe(0);
    expect(await listTasks(pool, orgId, { meetingId: m })).toHaveLength(1);
    const { rows } = await pool.query('select notes_key from tasks where meeting_id = $1', [m]);
    expect(rows[0].notes_key).toBe('502 checkout fix');
  });

  it('drops, at close only, a live task the final notes no longer have, unless someone touched or filed it', async () => {
    const m = await meeting();
    await syncMeetingTasks(pool, m, [b('Reversed idea', ['s1']), b('Edited idea', ['s2']), b('Filed idea', ['s3'])], { final: false });
    const tasks = await listTasks(pool, orgId, { meetingId: m });
    const id = (title: string) => tasks.find((t) => t.title === title)!.id;
    await updateTask(pool, orgId, id('Edited idea'), { status: 'in_progress' });
    expect(await setTaskIssue(pool, id('Filed idea'), 9, 'https://github.com/a/b/issues/9')).toBe(1);
    expect(await setTaskIssue(pool, '00000000-0000-0000-0000-000000000000', 9, 'https://github.com/a/b/issues/9')).toBe(0);
    const live = await syncMeetingTasks(pool, m, [], { final: false });
    expect(live.deleted).toEqual([]);
    const final = await syncMeetingTasks(pool, m, [], { final: true });
    expect(final.deleted).toEqual([id('Reversed idea')]);
    expect((await listTasks(pool, orgId, { meetingId: m })).map((t) => t.title).sort()).toEqual(['Edited idea', 'Filed idea']);
  });

  it('never deletes a legacy: task at close, whatever the notes say', async () => {
    const m = await meeting();
    await pool.query(
      `insert into tasks (org_id, meeting_id, title, notes_key, source) values ($1, $2, 'Copied from action_items', 'legacy:copied from action_items', 'meeting')`,
      [orgId, m],
    );
    const final = await syncMeetingTasks(pool, m, [], { final: true });
    expect(final.deleted).toEqual([]);
    expect((await listTasks(pool, orgId, { meetingId: m })).map((t) => t.title)).toEqual(['Copied from action_items']);
  });

  it('turns a sync into task:update events', () => {
    const sync = { orgId, meetingId: '3f8a1c2e-0000-4000-8000-000000000002', upserted: ['3f8a1c2e-0000-4000-8000-000000000003'], deleted: [], created: 1 };
    expect(syncEvents(sync)).toEqual([{ type: 'task:update', orgId, meetingId: sync.meetingId, taskIds: sync.upserted, action: 'upsert' }]);
    expect(syncEvents({ ...sync, upserted: [] })).toEqual([]);
  });
});

describe('ensureTask (voice tickets)', () => {
  it('creates the task once, and the later notes bullet joins it instead of adding a second (I4)', async () => {
    const m = await meeting();
    const first = await ensureTask(pool, m, { text: 'The 502 on the Razorpay webhook', owner: null, segmentIds: ['c1-35'] });
    const again = await ensureTask(pool, m, { text: 'The 502 on the Razorpay webhook', owner: null, segmentIds: ['c1-35'] });
    expect(again.task.id).toBe(first.task.id);
    await setTaskIssue(pool, first.task.id, 7, 'https://github.com/acme/app/issues/7');
    await syncMeetingTasks(pool, m, [
      b('Fix the Nginx proxy timeout for the Razorpay webhook', ['c1-34', 'c1-35'], 'Kabir'),
      b('Build the refresh token flow', ['c1-13'], 'Riya'),
    ], { final: true });
    const tasks = await listTasks(pool, orgId, { meetingId: m });
    expect(tasks).toHaveLength(2);
    expect(tasks.find((t) => t.githubIssueNumber === 7)).toMatchObject({
      id: first.task.id, title: 'Fix the Nginx proxy timeout for the Razorpay webhook', ownerText: 'Kabir',
      githubIssueUrl: 'https://github.com/acme/app/issues/7',
    });
  });

  it('does not let two concurrent writers create twins', async () => {
    const m = await meeting();
    await Promise.all([
      ensureTask(pool, m, { text: 'Rotate the keys', segmentIds: ['s1'] }),
      syncMeetingTasks(pool, m, [b('Rotate the keys', ['s1'])], { final: false }),
      ensureTask(pool, m, { text: 'Rotate the keys', segmentIds: ['s1'] }),
    ]);
    expect(await listTasks(pool, orgId, { meetingId: m })).toHaveLength(1);
  });
});
