import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Pool } from 'pg';
import { createPool } from '../../src/db/pool.js';
import { runMigrations } from '../../src/db/migrate.js';
import { createOrg, createMeeting } from '../../src/db/meetings.js';
import { setMemberAliases } from '../../src/db/accounts.js';
import {
  createTask, deleteTask, getTask, isMember, listTasks, matchAssignee, openTasksByPerson, updateTask,
} from '../../src/db/tasks.js';
import { makeMember } from '../helpers/accounts.js';

let pool: Pool;
let orgId: string;
let otherOrg: string;
let kabir: string;
let riya: string;
let meetingId: string;

beforeAll(async () => {
  pool = createPool();
  await runMigrations(pool);
  orgId = await createOrg(pool, 'tasks-db');
  otherOrg = await createOrg(pool, 'tasks-db-other');
  meetingId = await createMeeting(pool, { orgId, title: 'Planning', severity: 'SEV-3' });
  kabir = (await makeMember(pool, orgId, 'member', { name: 'Kabir Shah' })).userId;
  riya = (await makeMember(pool, orgId, 'viewer', { name: 'Riya Sen' })).userId;
  await setMemberAliases(pool, orgId, riya, ['Speaker 2']);
  await makeMember(pool, orgId, 'member', { name: 'Dev Patel' });
  await makeMember(pool, orgId, 'member', { name: 'Dev Rao' });
  await makeMember(pool, otherOrg, 'member', { name: 'Zara Other' });
});
afterAll(async () => {
  await pool.end();
});

describe('matchAssignee (owner matching)', () => {
  it('assigns exactly one match by full name, first name or alias, in any case', async () => {
    expect(await matchAssignee(pool, orgId, 'Kabir Shah')).toBe(kabir);
    expect(await matchAssignee(pool, orgId, '  kabir ')).toBe(kabir);
    expect(await matchAssignee(pool, orgId, 'speaker 2')).toBe(riya);
  });
  it('leaves none unassigned', async () => {
    expect(await matchAssignee(pool, orgId, 'Nobody')).toBeNull();
    expect(await matchAssignee(pool, orgId, '')).toBeNull();
    expect(await matchAssignee(pool, orgId, 'Zara')).toBeNull(); // another team's member
  });
  it('leaves several unassigned', async () => {
    expect(await matchAssignee(pool, orgId, 'Dev')).toBeNull();
  });
  it('never matches a disabled user', async () => {
    const gone = await makeMember(pool, orgId, 'member', { name: 'Omar Gone' });
    await pool.query('update users set disabled_at = now() where id = $1', [gone.userId]);
    expect(await matchAssignee(pool, orgId, 'Omar')).toBeNull();
  });
});

describe('task CRUD', () => {
  it('creates a manual task, edits it (marking it user-edited) and deletes it', async () => {
    const t = await createTask(pool, orgId, { title: 'Book the venue', assigneeUserId: kabir, dueDate: '2026-12-20' }, kabir);
    expect(t).toMatchObject({ title: 'Book the venue', assigneeUserId: kabir, assigneeName: 'Kabir Shah', dueDate: '2026-12-20', status: 'open', source: 'manual', editedByUser: false });
    const u = await updateTask(pool, orgId, t.id, { status: 'in_progress', dueDate: null });
    expect(u).toMatchObject({ status: 'in_progress', dueDate: null, editedByUser: true });
    expect(await getTask(pool, otherOrg, t.id)).toBeNull();
    expect(await updateTask(pool, otherOrg, t.id, { status: 'done' })).toBeNull();
    expect((await deleteTask(pool, orgId, t.id))?.id).toBe(t.id);
    expect(await getTask(pool, orgId, t.id)).toBeNull();
  });

  it('knows who is a member of the team', async () => {
    expect(await isMember(pool, orgId, kabir)).toBe(true);
    expect(await isMember(pool, otherOrg, kabir)).toBe(false);
  });
});

describe('listTasks', () => {
  it('filters by assignee, unassigned, status and meeting; not-done first, then due date', async () => {
    const late = await createTask(pool, orgId, { title: 'Late', assigneeUserId: kabir, dueDate: '2020-01-01' }, null);
    const soon = await createTask(pool, orgId, { title: 'Soon', assigneeUserId: kabir, dueDate: '2099-01-01' }, null);
    const undated = await createTask(pool, orgId, { title: 'Undated', assigneeUserId: kabir }, null);
    const done = await createTask(pool, orgId, { title: 'Done', assigneeUserId: kabir, dueDate: '2019-01-01', status: 'done' }, null);
    const loose = await createTask(pool, orgId, { title: 'Loose', meetingId }, null);

    expect((await listTasks(pool, orgId, { assignee: kabir })).map((t) => t.id)).toEqual([late.id, soon.id, undated.id, done.id]);
    expect((await listTasks(pool, orgId, { assignee: 'none' })).map((t) => t.id)).toContain(loose.id);
    expect((await listTasks(pool, orgId, { assignee: 'none' })).every((t) => t.assigneeUserId === null)).toBe(true);
    expect((await listTasks(pool, orgId, { status: 'done' })).map((t) => t.id)).toEqual([done.id]);
    const inMeeting = await listTasks(pool, orgId, { meetingId });
    expect(inMeeting.map((t) => t.id)).toEqual([loose.id]);
    expect(inMeeting[0]!.meetingTitle).toBe('Planning');
    expect(await listTasks(pool, otherOrg)).toEqual([]);
  });
});

describe('openTasksByPerson', () => {
  it('groups open tasks by person, named, unassigned last, done left out', async () => {
    const org = await createOrg(pool, 'tasks-db-brief');
    const a = await makeMember(pool, org, 'member', { name: 'Asha' });
    await createTask(pool, org, { title: 'A2', assigneeUserId: a.userId }, null);
    await createTask(pool, org, { title: 'A1', assigneeUserId: a.userId, dueDate: '2026-12-05' }, null);
    await createTask(pool, org, { title: 'Done', assigneeUserId: a.userId, status: 'done' }, null);
    await createTask(pool, org, { title: 'Nobody’s' }, null);
    const groups = await openTasksByPerson(pool, org);
    expect(groups.map((g) => [g.name, g.tasks.map((t) => t.title)])).toEqual([
      ['Asha', ['A1', 'A2']],
      [null, ['Nobody’s']],
    ]);
    expect(groups[0]).toMatchObject({ userId: a.userId, tasks: [{ dueDate: '2026-12-05' }, { dueDate: null }] });
  });
});
