import type { Express, Request } from 'express';
import type { Pool } from 'pg';
import { z } from 'zod';
import { TASK_STATUSES, type Task, type TaskUpdateEvent } from '@clausetrace/shared';
import { principalOf, requireRole } from '../auth/roles.js';
import { getMeeting } from '../db/meetings.js';
import { createTask, deleteTask, getTask, isMember, listTasks, updateTask, type TaskFilter } from '../db/tasks.js';

export const VIEWER_OWN_STATUS = 'Viewers can change the status of their own tasks only.';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const IsoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const Fields = {
  title: z.string().trim().min(1).max(500),
  assigneeUserId: z.string().uuid().nullable(),
  dueDate: IsoDate.nullable(),
  status: z.enum(TASK_STATUSES),
};
const CreateSchema = z.object({
  title: Fields.title,
  assigneeUserId: Fields.assigneeUserId.optional(),
  dueDate: Fields.dueDate.optional(),
  status: Fields.status.optional(),
  meetingId: z.string().uuid().nullable().optional(),
  orgId: z.string().optional(),
});
const PatchSchema = z
  .object({
    title: Fields.title.optional(),
    assigneeUserId: Fields.assigneeUserId.optional(),
    dueDate: Fields.dueDate.optional(),
    status: Fields.status.optional(),
  })
  .strict()
  .refine((b) => Object.keys(b).length > 0);

export function mountTaskRoutes(
  app: Express,
  d: { pool: Pool; orgOf: (req: Request) => string | null; announce?: (event: TaskUpdateEvent) => void },
): void {
  /** The token's team; in development, with no token, the query's or the body's. */
  const orgFor = (req: Request): string | null => {
    const fromReq = typeof req.query.orgId === 'string' ? req.query.orgId : typeof req.body?.orgId === 'string' ? req.body.orgId : '';
    const org = d.orgOf(req) ?? fromReq;
    return UUID.test(org) ? org : null;
  };
  const tell = (task: Pick<Task, 'id' | 'meetingId'>, orgId: string, action: TaskUpdateEvent['action']): void => {
    try {
      d.announce?.({ type: 'task:update', orgId, meetingId: task.meetingId, taskIds: [task.id], action });
    } catch (err) {
      console.error(JSON.stringify({ msg: 'task announce failed' }), err);
    }
  };

  app.get('/api/tasks', requireRole('viewer'), (req, res) => {
    const orgId = orgFor(req);
    if (orgId === null) return void res.status(400).json({ error: 'invalid_org' });
    const filter: TaskFilter = {};
    const { assignee, status, meeting } = req.query;
    if (typeof assignee === 'string' && assignee !== '') {
      if (assignee === 'me') {
        const me = principalOf(req)?.userId ?? null;
        if (me === null) return void res.status(400).json({ error: 'no_user', reason: 'Sign in with your account to see your own tasks.' });
        filter.assignee = me;
      } else if (assignee === 'none') filter.assignee = 'none';
      else if (UUID.test(assignee)) filter.assignee = assignee;
      else return void res.status(400).json({ error: 'invalid_query' });
    }
    if (typeof status === 'string' && status !== '') {
      const s = Fields.status.safeParse(status);
      if (!s.success) return void res.status(400).json({ error: 'invalid_query' });
      filter.status = s.data;
    }
    if (typeof meeting === 'string' && meeting !== '') {
      if (!UUID.test(meeting)) return void res.status(400).json({ error: 'invalid_query' });
      filter.meetingId = meeting;
    }
    void listTasks(d.pool, orgId, filter)
      .then((tasks) => res.json(tasks))
      .catch((err) => {
      console.error(JSON.stringify({ msg: 'task route failed', route: 'GET /api/tasks' }), err);
      res.status(500).json({ error: 'read_failed' });
    });
  });

  app.post('/api/tasks', requireRole('member'), (req, res) => {
    const parsed = CreateSchema.safeParse(req.body);
    const orgId = orgFor(req);
    if (orgId === null) return void res.status(400).json({ error: 'invalid_org' });
    if (!parsed.success) return void res.status(400).json({ error: 'invalid_body' });
    const body = parsed.data;
    void (async () => {
      if (body.meetingId) {
        const m = await getMeeting(d.pool, body.meetingId);
        if (m === null || m.orgId !== orgId) return void res.status(404).json({ error: 'not_found' });
      }
      if (body.assigneeUserId && !(await isMember(d.pool, orgId, body.assigneeUserId))) {
        return void res.status(400).json({ error: 'invalid_assignee', reason: 'That person is not in this team.' });
      }
      const task = await createTask(
        d.pool,
        orgId,
        { title: body.title, assigneeUserId: body.assigneeUserId ?? null, dueDate: body.dueDate ?? null, ...(body.status ? { status: body.status } : {}), meetingId: body.meetingId ?? null },
        principalOf(req)?.userId ?? null,
      );
      tell(task, orgId, 'upsert');
      res.status(201).json(task);
    })().catch((err) => {
      console.error(JSON.stringify({ msg: 'task route failed', route: 'POST /api/tasks' }), err);
      res.status(500).json({ error: 'create_failed' });
    });
  });

  // No requireRole here: a Viewer may change the status of their own task (spec role matrix).
  app.patch('/api/tasks/:id', (req, res) => {
    const parsed = PatchSchema.safeParse(req.body);
    const orgId = orgFor(req);
    if (orgId === null) return void res.status(400).json({ error: 'invalid_org' });
    if (!parsed.success || !UUID.test(req.params.id)) return void res.status(400).json({ error: 'invalid_body' });
    const patch = parsed.data;
    void (async () => {
      const task = await getTask(d.pool, orgId, req.params.id);
      if (task === null) return void res.status(404).json({ error: 'not_found' });
      const p = principalOf(req);
      if (p !== null && p.role === 'viewer') {
        const statusOnly = Object.keys(patch).every((k) => k === 'status');
        if (!statusOnly || task.assigneeUserId === null || task.assigneeUserId !== p.userId) {
          return void res.status(403).json({ error: 'forbidden', reason: VIEWER_OWN_STATUS });
        }
      }
      if (patch.assigneeUserId && !(await isMember(d.pool, orgId, patch.assigneeUserId))) {
        return void res.status(400).json({ error: 'invalid_assignee', reason: 'That person is not in this team.' });
      }
      const updated = await updateTask(d.pool, orgId, task.id, patch);
      if (updated === null) return void res.status(404).json({ error: 'not_found' });
      tell(updated, orgId, 'upsert');
      res.json(updated);
    })().catch((err) => {
      console.error(JSON.stringify({ msg: 'task route failed', route: 'PATCH /api/tasks/:id' }), err);
      res.status(500).json({ error: 'update_failed' });
    });
  });

  app.delete('/api/tasks/:id', requireRole('member'), (req, res) => {
    const orgId = orgFor(req);
    if (orgId === null) return void res.status(400).json({ error: 'invalid_org' });
    if (!UUID.test(req.params.id)) return void res.status(400).json({ error: 'invalid_id' });
    void deleteTask(d.pool, orgId, req.params.id)
      .then((gone) => {
        if (gone === null) return void res.status(404).json({ error: 'not_found' });
        tell(gone, orgId, 'delete');
        res.status(204).end();
      })
      .catch((err) => {
      console.error(JSON.stringify({ msg: 'task route failed', route: 'DELETE /api/tasks/:id' }), err);
      res.status(500).json({ error: 'delete_failed' });
    });
  });
}
