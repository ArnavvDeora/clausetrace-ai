import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import request from 'supertest';
import type { Express } from 'express';
import type { Pool } from 'pg';
import type { TaskUpdateEvent } from '@clausetrace/shared';
import { createPool } from '../../src/db/pool.js';
import { runMigrations } from '../../src/db/migrate.js';
import { createOrg, createMeeting } from '../../src/db/meetings.js';
import { createTask } from '../../src/db/tasks.js';
import { signJwt } from '../../src/auth/jwt.js';
import type { Role } from '../../src/auth/roles.js';
import { createServer } from '../../src/server.js';
import { VIEWER_OWN_STATUS } from '../../src/routes/tasks.js';
import { makeMember, TEST_SECRET, type TestMember } from '../helpers/accounts.js';

vi.setConfig({ testTimeout: 30_000, hookTimeout: 60_000 });

const ROLES: Role[] = ['viewer', 'member', 'admin', 'owner'];
const who = {} as Record<Role, TestMember>;
const announced: TaskUpdateEvent[] = [];
let pool: Pool;
let orgA: string;
let orgB: string;
let meeting: string;
let app: Express;

beforeAll(async () => {
  pool = createPool();
  await runMigrations(pool);
  orgA = await createOrg(pool, 'tasks-http-a');
  orgB = await createOrg(pool, 'tasks-http-b');
  meeting = await createMeeting(pool, { orgId: orgA, title: 'Tasks', severity: 'SEV-3' });
  for (const role of ROLES) who[role] = await makeMember(pool, orgA, role, { name: `Pat ${role}` });
  app = createServer({ pool, authSecret: TEST_SECRET, allowLinks: false, onTaskChanged: (e) => announced.push(e) });
});
afterAll(async () => {
  await pool.end();
});

const as = (role: Role) => ({ authorization: `Bearer ${who[role].token}` });
const fresh = (assignee: string | null = null) => createTask(pool, orgA, { title: 'Seeded', assigneeUserId: assignee }, null);
const MEMBER_ONLY = { error: 'forbidden', reason: 'This needs the Member role or higher.' };

describe('tasks role matrix', () => {
  for (const role of ROLES) {
    const writer = role !== 'viewer';

    it(`read tasks: ${role} is allowed`, async () => {
      await request(app).get('/api/tasks').set(as(role)).expect(200);
    });

    it(`create a task: ${role} is ${writer ? 'allowed' : 'refused'}`, async () => {
      const res = await request(app).post('/api/tasks').set(as(role)).send({ title: 'Book the venue', meetingId: meeting });
      if (writer) {
        expect(res.status).toBe(201);
        expect(res.body).toMatchObject({ title: 'Book the venue', source: 'manual', meetingId: meeting });
      } else {
        expect(res.status).toBe(403);
        expect(res.body).toEqual(MEMBER_ONLY);
      }
    });

    it(`edit someone else's task: ${role} is ${writer ? 'allowed' : 'refused'}`, async () => {
      const t = await fresh(who.owner.userId);
      const res = await request(app).patch(`/api/tasks/${t.id}`).set(as(role)).send({ title: 'Renamed', dueDate: '2026-12-31' });
      if (writer) expect(res.body).toMatchObject({ title: 'Renamed', dueDate: '2026-12-31', editedByUser: true });
      else expect(res.body).toEqual({ error: 'forbidden', reason: VIEWER_OWN_STATUS });
      expect(res.status).toBe(writer ? 200 : 403);
    });

    it(`change the status of someone else's task: ${role} is ${writer ? 'allowed' : 'refused'}`, async () => {
      const t = await fresh(who.owner.userId);
      const res = await request(app).patch(`/api/tasks/${t.id}`).set(as(role)).send({ status: 'done' });
      expect(res.status).toBe(writer ? 200 : 403);
    });

    it(`change the status of an unassigned task: ${role} is ${writer ? 'allowed' : 'refused'}`, async () => {
      const t = await fresh(null);
      const res = await request(app).patch(`/api/tasks/${t.id}`).set(as(role)).send({ status: 'in_progress' });
      expect(res.status).toBe(writer ? 200 : 403);
    });

    it(`change the status of own task: ${role} is allowed`, async () => {
      const t = await fresh(who[role].userId);
      const res = await request(app).patch(`/api/tasks/${t.id}`).set(as(role)).send({ status: 'in_progress' });
      expect(res.status).toBe(200);
      expect(res.body.status).toBe('in_progress');
    });

    it(`edit more than the status of own task: ${role} is ${writer ? 'allowed' : 'refused'}`, async () => {
      const t = await fresh(who[role].userId);
      const res = await request(app).patch(`/api/tasks/${t.id}`).set(as(role)).send({ status: 'done', assigneeUserId: null });
      expect(res.status).toBe(writer ? 200 : 403);
    });

    it(`delete a task: ${role} is ${writer ? 'allowed' : 'refused'}`, async () => {
      const t = await fresh();
      const res = await request(app).delete(`/api/tasks/${t.id}`).set(as(role));
      expect(res.status).toBe(writer ? 204 : 403);
      if (!writer) expect(res.body).toEqual(MEMBER_ONLY);
    });
  }
});

describe('tasks queries and validation', () => {
  it('filters by me, a person, none, status and meeting', async () => {
    const mine = await fresh(who.member.userId);
    const loose = await fresh(null);
    const me = await request(app).get('/api/tasks?assignee=me').set(as('member')).expect(200);
    expect(me.body.every((t: { assigneeUserId: string }) => t.assigneeUserId === who.member.userId)).toBe(true);
    expect(me.body.map((t: { id: string }) => t.id)).toContain(mine.id);
    const byId = await request(app).get(`/api/tasks?assignee=${who.member.userId}`).set(as('viewer')).expect(200);
    expect(byId.body.map((t: { id: string }) => t.id)).toContain(mine.id);
    const none = await request(app).get('/api/tasks?assignee=none').set(as('viewer')).expect(200);
    expect(none.body.map((t: { id: string }) => t.id)).toContain(loose.id);
    await request(app).get('/api/tasks?status=done').set(as('viewer')).expect(200);
    await request(app).get(`/api/tasks?meeting=${meeting}`).set(as('viewer')).expect(200);
    await request(app).get('/api/tasks?status=blocked').set(as('viewer')).expect(400);
    await request(app).get('/api/tasks?assignee=bob').set(as('viewer')).expect(400);
  });

  it('refuses an assignee who is not in the team, and an empty patch', async () => {
    const outsider = await makeMember(pool, orgB, 'member');
    const t = await fresh();
    const bad = await request(app).patch(`/api/tasks/${t.id}`).set(as('member')).send({ assigneeUserId: outsider.userId });
    expect(bad.status).toBe(400);
    expect(bad.body.error).toBe('invalid_assignee');
    await request(app).patch(`/api/tasks/${t.id}`).set(as('member')).send({}).expect(400);
    await request(app).post('/api/tasks').set(as('member')).send({ title: '   ' }).expect(400);
  });

  it('says why a link cannot ask for "my" tasks', async () => {
    const on = createServer({ pool, authSecret: TEST_SECRET, allowLinks: true });
    const link = signJwt({ org: orgA, sub: 'link', role: 'viewer' }, TEST_SECRET, 3600);
    const res = await request(on).get('/api/tasks?assignee=me').set('authorization', `Bearer ${link}`);
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('no_user');
  });

  it('announces every change to the team', async () => {
    announced.length = 0;
    const created = await request(app).post('/api/tasks').set(as('member')).send({ title: 'Announce me' }).expect(201);
    await request(app).patch(`/api/tasks/${created.body.id}`).set(as('member')).send({ status: 'done' }).expect(200);
    await request(app).delete(`/api/tasks/${created.body.id}`).set(as('member')).expect(204);
    expect(announced.map((e) => [e.orgId, e.taskIds, e.action])).toEqual([
      [orgA, [created.body.id], 'upsert'],
      [orgA, [created.body.id], 'upsert'],
      [orgA, [created.body.id], 'delete'],
    ]);
  });
});

describe('tasks cross-team isolation', () => {
  it('hides team A’s tasks from team B’s Owner behind a 404', async () => {
    const outsider = await makeMember(pool, orgB, 'owner');
    const t = await fresh();
    const h = { authorization: `Bearer ${outsider.token}` };
    expect((await request(app).get('/api/tasks').set(h).expect(200)).body).toEqual([]);
    await request(app).patch(`/api/tasks/${t.id}`).set(h).send({ status: 'done' }).expect(404);
    await request(app).delete(`/api/tasks/${t.id}`).set(h).expect(404);
    await request(app).post('/api/tasks').set(h).send({ title: 'x', meetingId: meeting }).expect(404);
  });
});

describe('task route failures', () => {
  it('log the route and the error, and answer 500', async () => {
    const real = pool.query.bind(pool) as (...a: unknown[]) => unknown;
    const q = vi.spyOn(pool, 'query').mockImplementation(((...a: unknown[]) =>
      typeof a[0] === 'string' && a[0].includes('tasks') ? Promise.reject(new Error('db down')) : real(...a)) as never);
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      await request(app).get('/api/tasks').set(as('member')).expect(500, { error: 'read_failed' });
      expect(log.mock.calls.some((c) => String(c[0]).includes('GET /api/tasks') && c[1] instanceof Error)).toBe(true);
    } finally {
      q.mockRestore();
      log.mockRestore();
    }
  });
});
