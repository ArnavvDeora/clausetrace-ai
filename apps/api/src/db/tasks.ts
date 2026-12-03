import type { Pool } from 'pg';
import type { PersonTasks, Task, TaskStatus } from '@clausetrace/shared';
import type { Db } from './accounts.js';

/** Every column a Task needs, with the assignee's name and the meeting's title. */
export const TASK_SELECT = `
  select t.id, t.title, t.assignee_user_id, u.name as assignee_name, t.owner_text,
         t.due_date::text as due_date, t.due_phrase, t.status::text as status,
         t.meeting_id, m.title as meeting_title, t.segment_ids, t.github_issue_number, t.github_issue_url,
         t.source::text as source, t.notes_text, t.edited_by_user, t.created_at, t.updated_at
    from tasks t
    left join users u on u.id = t.assignee_user_id
    left join meetings m on m.id = t.meeting_id`;

export function toTask(r: Record<string, unknown>): Task {
  return {
    id: r.id as string,
    title: r.title as string,
    assigneeUserId: (r.assignee_user_id as string | null) ?? null,
    assigneeName: (r.assignee_name as string | null) ?? null,
    ownerText: (r.owner_text as string | null) ?? null,
    dueDate: (r.due_date as string | null) ?? null,
    duePhrase: (r.due_phrase as string | null) ?? null,
    status: r.status as TaskStatus,
    meetingId: (r.meeting_id as string | null) ?? null,
    meetingTitle: (r.meeting_title as string | null) ?? null,
    segmentIds: (r.segment_ids as string[]) ?? [],
    githubIssueNumber: (r.github_issue_number as number | null) ?? null,
    githubIssueUrl: (r.github_issue_url as string | null) ?? null,
    source: r.source as 'meeting' | 'manual',
    notesText: (r.notes_text as string | null) ?? null,
    editedByUser: r.edited_by_user as boolean,
    createdAt: new Date(r.created_at as string).toISOString(),
    updatedAt: new Date(r.updated_at as string).toISOString(),
  };
}

/**
 * The member a spoken owner names: full name, first name or alias, case-insensitive.
 * Exactly one member, or null — a guess between two people is worse than no assignee.
 * Same rule as copy_action_items_to_tasks() in 019_tasks.sql.
 */
export async function matchAssignee(db: Db, orgId: string, ownerText: string): Promise<string | null> {
  const owner = ownerText.trim();
  if (owner === '') return null;
  const { rows } = await db.query<{ user_id: string }>(
    `select distinct m.user_id
       from memberships m join users u on u.id = m.user_id
      where m.org_id = $1 and u.disabled_at is null
        and (lower(btrim(u.name)) = lower($2)
             or lower(split_part(btrim(u.name), ' ', 1)) = lower($2)
             or exists (select 1 from unnest(m.aliases) al where lower(btrim(al)) = lower($2)))`,
    [orgId, owner],
  );
  return rows.length === 1 ? rows[0]!.user_id : null;
}

export async function isMember(db: Db, orgId: string, userId: string): Promise<boolean> {
  const { rowCount } = await db.query('select 1 from memberships where org_id = $1 and user_id = $2', [orgId, userId]);
  return (rowCount ?? 0) > 0;
}

export interface TaskFilter {
  /** A user id, or 'none' for unassigned. */
  assignee?: string | 'none';
  status?: TaskStatus;
  meetingId?: string;
}

/** Not done first, then soonest due (overdue is soonest), undated last, newest first. */
const ORDER = `order by (t.status = 'done'), t.due_date asc nulls last, t.created_at desc`;

export async function listTasks(db: Db, orgId: string, filter: TaskFilter = {}): Promise<Task[]> {
  const where = ['t.org_id = $1'];
  const params: unknown[] = [orgId];
  if (filter.assignee === 'none') where.push('t.assignee_user_id is null');
  else if (filter.assignee !== undefined) {
    params.push(filter.assignee);
    where.push(`t.assignee_user_id = $${params.length}`);
  }
  if (filter.status !== undefined) {
    params.push(filter.status);
    where.push(`t.status = $${params.length}::task_status`);
  }
  if (filter.meetingId !== undefined) {
    params.push(filter.meetingId);
    where.push(`t.meeting_id = $${params.length}`);
  }
  const { rows } = await db.query(`${TASK_SELECT} where ${where.join(' and ')} ${ORDER}`, params);
  return rows.map(toTask);
}

export async function getTask(db: Db, orgId: string, id: string): Promise<Task | null> {
  const { rows } = await db.query(`${TASK_SELECT} where t.org_id = $1 and t.id = $2`, [orgId, id]);
  return rows[0] ? toTask(rows[0]) : null;
}

export interface NewTask {
  title: string;
  assigneeUserId?: string | null;
  dueDate?: string | null;
  status?: TaskStatus;
  meetingId?: string | null;
}

export async function createTask(db: Db, orgId: string, input: NewTask, createdBy: string | null): Promise<Task> {
  const { rows } = await db.query<{ id: string }>(
    `insert into tasks (org_id, title, assignee_user_id, due_date, status, meeting_id, source, created_by)
     values ($1, $2, $3, $4, coalesce($5::task_status, 'open'), $6, 'manual', $7) returning id`,
    [orgId, input.title.trim(), input.assigneeUserId ?? null, input.dueDate ?? null, input.status ?? null, input.meetingId ?? null, createdBy],
  );
  return (await getTask(db, orgId, rows[0]!.id))!;
}

export interface TaskPatch {
  title?: string;
  assigneeUserId?: string | null;
  dueDate?: string | null;
  status?: TaskStatus;
}

/** A person's edit: from now on the notes never overwrite what they set. */
export async function updateTask(db: Db, orgId: string, id: string, patch: TaskPatch): Promise<Task | null> {
  const sets = ['edited_by_user = true', 'updated_at = now()'];
  const params: unknown[] = [orgId, id];
  const set = (column: string, value: unknown, cast = ''): void => {
    params.push(value);
    sets.push(`${column} = $${params.length}${cast}`);
  };
  if (patch.title !== undefined) set('title', patch.title.trim());
  if (patch.assigneeUserId !== undefined) set('assignee_user_id', patch.assigneeUserId);
  if (patch.dueDate !== undefined) set('due_date', patch.dueDate, '::date');
  if (patch.status !== undefined) set('status', patch.status, '::task_status');
  const { rowCount } = await db.query(`update tasks set ${sets.join(', ')} where org_id = $1 and id = $2`, params);
  return (rowCount ?? 0) > 0 ? getTask(db, orgId, id) : null;
}

export async function deleteTask(db: Db, orgId: string, id: string): Promise<Task | null> {
  const before = await getTask(db, orgId, id);
  if (before === null) return null;
  await db.query('delete from tasks where org_id = $1 and id = $2', [orgId, id]);
  return before;
}

/** What each person still has open, for the brief. Unassigned work comes last. */
export async function openTasksByPerson(pool: Db | Pool, orgId: string): Promise<PersonTasks[]> {
  const { rows } = await pool.query<{ id: string; title: string; due_date: string | null; assignee_user_id: string | null; name: string | null }>(
    `select t.id, t.title, t.due_date::text as due_date, t.assignee_user_id, u.name
       from tasks t left join users u on u.id = t.assignee_user_id
      where t.org_id = $1 and t.status <> 'done'
      order by (t.assignee_user_id is null), lower(coalesce(u.name, '')), t.assignee_user_id,
               t.due_date asc nulls last, t.created_at`,
    [orgId],
  );
  const groups: PersonTasks[] = [];
  for (const r of rows) {
    let g = groups.at(-1);
    if (g === undefined || g.userId !== r.assignee_user_id) {
      g = { userId: r.assignee_user_id, name: r.assignee_user_id === null ? null : r.name, tasks: [] };
      groups.push(g);
    }
    g.tasks.push({ id: r.id, title: r.title, dueDate: r.due_date });
  }
  return groups;
}
