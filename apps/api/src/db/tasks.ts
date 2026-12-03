import type { Pool, PoolClient } from 'pg';
import type { NoteBullet, PersonTasks, Task, TaskStatus, TaskUpdateEvent } from '@clausetrace/shared';
import { notesKey, pairBullets } from '../pipeline/task-match.js';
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

export interface TaskSync {
  orgId: string;
  meetingId: string;
  /** Tasks created or changed by this pass. */
  upserted: string[];
  deleted: string[];
  created: number;
}

interface MeetingTaskRow {
  id: string;
  title: string;
  notes_key: string | null;
  notes_text: string | null;
  segment_ids: string[];
  github_issue_url: string | null;
}

/** One writer per meeting at a time: the live sync, the close pass and a voice ticket. */
async function inMeetingLock<T>(
  pool: Pool,
  meetingId: string,
  fn: (client: PoolClient, orgId: string, existing: MeetingTaskRow[]) => Promise<T>,
): Promise<T | null> {
  const client = await pool.connect();
  try {
    await client.query('begin');
    await client.query('select pg_advisory_xact_lock(hashtext($1))', [`tasks:${meetingId}`]);
    const m = await client.query<{ org_id: string }>('select org_id from meetings where id = $1', [meetingId]);
    if (m.rows[0] === undefined) {
      await client.query('rollback');
      return null;
    }
    const { rows } = await client.query<MeetingTaskRow>(
      `select id, title, notes_key, notes_text, segment_ids, github_issue_url
         from tasks where meeting_id = $1 and source = 'meeting' order by created_at, id`,
      [meetingId],
    );
    const out = await fn(client, m.rows[0].org_id, rows);
    await client.query('commit');
    return out;
  } catch (err) {
    await client.query('rollback').catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

const candidates = (rows: MeetingTaskRow[]) =>
  rows.map((r) => ({ id: r.id, text: r.notes_text ?? r.title, segmentIds: r.segment_ids, filed: r.github_issue_url !== null }));

function freeKey(base: string, used: Set<string>): string {
  let key = base;
  for (let n = 2; used.has(key); n++) key = `${base}#${n}`;
  used.add(key);
  return key;
}

/**
 * The bullet's wording and cited lines always; its title, owner, assignee and due only
 * while no person has edited the task. Status is never the notes' to set.
 */
async function applyBullet(client: PoolClient, orgId: string, taskId: string, bullet: NoteBullet): Promise<void> {
  const owner = bullet.owner?.trim() || null;
  const assignee = owner === null ? null : await matchAssignee(client, orgId, owner);
  await client.query(
    `update tasks set
        notes_text = $2,
        segment_ids = (select array(select distinct unnest(segment_ids || $3::text[]))),
        title = case when edited_by_user then title else $2 end,
        owner_text = case when edited_by_user or $4::text is null then owner_text else $4 end,
        assignee_user_id = case when edited_by_user or $4::text is null then assignee_user_id else $5::uuid end,
        due_phrase = case when edited_by_user or $6::text is null then due_phrase else $6 end,
        due_date = case when edited_by_user or $6::text is null then due_date else $7::date end,
        updated_at = now()
      where id = $1`,
    [taskId, bullet.text, bullet.segmentIds, owner, assignee, bullet.due?.phrase ?? null, bullet.due?.date ?? null],
  );
}

async function insertBullet(client: PoolClient, orgId: string, meetingId: string, bullet: NoteBullet, key: string): Promise<string> {
  const owner = bullet.owner?.trim() || null;
  const assignee = owner === null ? null : await matchAssignee(client, orgId, owner);
  const { rows } = await client.query<{ id: string }>(
    `insert into tasks (org_id, meeting_id, title, notes_text, notes_key, owner_text, assignee_user_id,
                        due_phrase, due_date, segment_ids, source)
     values ($1, $2, $3, $3, $4, $5, $6, $7, $8, $9, 'meeting') returning id`,
    [orgId, meetingId, bullet.text, key, owner, assignee, bullet.due?.phrase ?? null, bullet.due?.date ?? null, bullet.segmentIds],
  );
  return rows[0]!.id;
}

/**
 * Every action item of a notes version becomes (or stays) a task, keyed by
 * (meeting_id, notes_key). `final` is the close pass: only then may a task the notes
 * dropped be deleted, and only if nobody touched it, it has no issue, it is still open
 * and no voice ticket made it (nor the legacy copy 019 made).
 */
export async function syncMeetingTasks(
  pool: Pool,
  meetingId: string,
  bullets: NoteBullet[],
  opts: { final: boolean },
): Promise<TaskSync> {
  const result = await inMeetingLock(pool, meetingId, async (client, orgId, existing) => {
    const pairs = pairBullets(candidates(existing), bullets);
    const used = new Set(existing.map((e) => e.notes_key).filter((k): k is string => k !== null));
    const upserted: string[] = [];
    let created = 0;
    for (const [i, bullet] of bullets.entries()) {
      const taskId = pairs.get(i);
      if (taskId !== undefined) {
        await applyBullet(client, orgId, taskId, bullet);
        upserted.push(taskId);
      } else {
        upserted.push(await insertBullet(client, orgId, meetingId, bullet, freeKey(notesKey(bullet.text), used)));
        created++;
      }
    }
    let deleted: string[] = [];
    if (opts.final) {
      const { rows } = await client.query<{ id: string }>(
        `delete from tasks
          where meeting_id = $1 and source = 'meeting' and not edited_by_user and github_issue_url is null
            and status = 'open' and notes_key not like 'voice:%' and notes_key not like 'legacy:%' and not (id = any($2::uuid[]))
          returning id`,
        [meetingId, upserted],
      );
      deleted = rows.map((r) => r.id);
    }
    return { orgId, meetingId, upserted, deleted, created };
  });
  return result ?? { orgId: '', meetingId, upserted: [], deleted: [], created: 0 };
}

/**
 * "Make a ticket for that": the task the issue hangs on, made now rather than at close.
 * It joins an existing task for the same work; its key says a voice ticket made it.
 */
export async function ensureTask(
  pool: Pool,
  meetingId: string,
  item: { text: string; owner?: string | null; segmentIds: string[] },
): Promise<{ task: Task; sync: TaskSync }> {
  const result = await inMeetingLock(pool, meetingId, async (client, orgId, existing) => {
    const bullet: NoteBullet = { text: item.text, segmentIds: item.segmentIds, owner: item.owner ?? null };
    const match = pairBullets(candidates(existing), [bullet]).get(0);
    let id = match;
    let created = 0;
    if (id === undefined) {
      const used = new Set(existing.map((e) => e.notes_key).filter((k): k is string => k !== null));
      id = await insertBullet(client, orgId, meetingId, bullet, freeKey(`voice:${notesKey(item.text)}`, used));
      created = 1;
    }
    const task = (await getTask(client, orgId, id))!;
    return { task, sync: { orgId, meetingId, upserted: created === 1 ? [id] : [], deleted: [], created } };
  });
  if (result === null) throw new Error(`meeting ${meetingId} not found`);
  return result;
}

/** Rows updated: 0 means the task is gone (deleted while its issue was being filed). */
export async function setTaskIssue(db: Db, id: string, number: number, url: string): Promise<number> {
  const res = await db.query('update tasks set github_issue_number = $2, github_issue_url = $3, updated_at = now() where id = $1', [id, number, url]);
  return res.rowCount ?? 0;
}

export function syncEvents(sync: TaskSync): TaskUpdateEvent[] {
  if (sync.orgId === '') return [];
  const events: TaskUpdateEvent[] = [];
  if (sync.upserted.length > 0) events.push({ type: 'task:update', orgId: sync.orgId, meetingId: sync.meetingId, taskIds: sync.upserted, action: 'upsert' });
  if (sync.deleted.length > 0) events.push({ type: 'task:update', orgId: sync.orgId, meetingId: sync.meetingId, taskIds: sync.deleted, action: 'delete' });
  return events;
}