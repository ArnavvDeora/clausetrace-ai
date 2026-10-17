import type { Pool } from 'pg';

export interface OpenActionItem {
  id: string;
  text: string;
  owner: string | null;
  meetingId: string;
  meetingTitle: string;
  createdAt: string;
}

/** What the team said it would do and has not yet done, newest first. */
export async function openActionItems(
  pool: Pool,
  orgId: string,
  limit = 20,
): Promise<OpenActionItem[]> {
  const { rows } = await pool.query(
    `select a.id, a.text, a.owner, a.meeting_id, m.title, a.created_at
       from action_items a join meetings m on m.id = a.meeting_id
      where a.org_id = $1 and a.status = 'open'
      order by a.created_at desc
      limit $2`,
    [orgId, limit],
  );
  return rows.map((r) => ({
    id: r.id,
    text: r.text,
    owner: r.owner,
    meetingId: r.meeting_id,
    meetingTitle: r.title,
    createdAt: new Date(r.created_at).toISOString(),
  }));
}

/** False when no such item exists, so the caller can answer 404 rather than guess. */
export async function setActionItemStatus(
  pool: Pool,
  id: string,
  status: 'open' | 'done',
  closedInMeeting?: string,
  /** Null in development, where nothing is scoped. */
  orgId: string | null = null,
): Promise<boolean> {
  const { rowCount } = await pool.query(
    `update action_items set status = $2, closed_in_meeting = $3
      where id = $1 and ($4::uuid is null or org_id = $4::uuid)`,
    [id, status, status === 'done' ? (closedInMeeting ?? null) : null, orgId],
  );
  return (rowCount ?? 0) > 0;
}
