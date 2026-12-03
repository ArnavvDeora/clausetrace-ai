import type { Pool } from 'pg';
import { ensureTask, setTaskIssue } from './tasks.js';

export interface OpenActionItem {
  id: string;
  text: string;
  owner: string | null;
  meetingId: string;
  meetingTitle: string;
  createdAt: string;
}

/** What the team said it would do and has not yet done, newest first (from tasks). */
export async function openActionItems(pool: Pool, orgId: string, limit = 20): Promise<OpenActionItem[]> {
  const { rows } = await pool.query(
    `select t.id, t.title, coalesce(u.name, t.owner_text) as owner, t.meeting_id, m.title as meeting_title, t.created_at
       from tasks t join meetings m on m.id = t.meeting_id
       left join users u on u.id = t.assignee_user_id
      where t.org_id = $1 and t.status <> 'done'
      order by t.created_at desc
      limit $2`,
    [orgId, limit],
  );
  return rows.map((r) => ({
    id: r.id,
    text: r.title,
    owner: r.owner,
    meetingId: r.meeting_id,
    meetingTitle: r.meeting_title,
    createdAt: new Date(r.created_at).toISOString(),
  }));
}

/**
 * The old "mark done" (OpenItems panel). A person's edit like any other. Null when no
 * such task is visible, so the caller can answer 404. `closedInMeeting` is accepted for
 * the old body and no longer stored: nothing ever read it.
 */
export async function setActionItemStatus(
  pool: Pool,
  id: string,
  status: 'open' | 'done',
  _closedInMeeting?: string,
  /** Null in development, where nothing is scoped. */
  orgId: string | null = null,
): Promise<{ orgId: string; meetingId: string | null } | null> {
  const { rows } = await pool.query<{ org_id: string; meeting_id: string | null }>(
    `update tasks set status = $2::task_status, edited_by_user = true, updated_at = now()
      where id = $1 and ($3::uuid is null or org_id = $3::uuid)
      returning org_id, meeting_id`,
    [id, status, orgId],
  );
  return rows[0] ? { orgId: rows[0].org_id, meetingId: rows[0].meeting_id } : null;
}

export interface MeetingActionItem {
  id: string;
  /** The bullet's wording (how the room finds the bullet to link), else the title. */
  text: string;
  owner: string | null;
  segmentIds: string[];
  issue: { number: number; url: string } | null;
}

const toItem = (r: Record<string, unknown>): MeetingActionItem => ({
  id: r.id as string,
  text: ((r.notes_text as string | null) ?? r.title) as string,
  owner: (r.owner_text as string | null) ?? null,
  segmentIds: (r.segment_ids as string[]) ?? [],
  issue:
    r.github_issue_number === null || r.github_issue_url === null
      ? null
      : { number: r.github_issue_number as number, url: r.github_issue_url as string },
});

/** A ticket asked for mid-meeting needs its task now: see ensureTask. */
export async function ensureActionItem(
  pool: Pool,
  meetingId: string,
  item: { text: string; owner?: string | null; segmentIds: string[] },
): Promise<MeetingActionItem> {
  const { task } = await ensureTask(pool, meetingId, item);
  return toItem({
    id: task.id, title: task.title, notes_text: task.notesText, owner_text: task.ownerText, segment_ids: task.segmentIds,
    github_issue_number: task.githubIssueNumber, github_issue_url: task.githubIssueUrl,
  });
}

export async function setIssue(pool: Pool, id: string, number: number, url: string): Promise<number> {
  return setTaskIssue(pool, id, number, url);
}

export async function meetingActionItems(pool: Pool, meetingId: string): Promise<MeetingActionItem[]> {
  const { rows } = await pool.query(
    `select id, title, notes_text, owner_text, segment_ids, github_issue_number, github_issue_url
       from tasks where meeting_id = $1 and source = 'meeting' order by created_at, id`,
    [meetingId],
  );
  return rows.map(toItem);
}
