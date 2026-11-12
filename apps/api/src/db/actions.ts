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

export interface MeetingActionItem {
  id: string;
  text: string;
  owner: string | null;
  segmentIds: string[];
  issue: { number: number; url: string } | null;
}

const toItem = (r: Record<string, unknown>): MeetingActionItem => ({
  id: r.id as string,
  text: r.text as string,
  owner: (r.owner as string | null) ?? null,
  segmentIds: (r.segment_ids as string[]) ?? [],
  issue: r.issue_number === null ? null : { number: r.issue_number as number, url: r.issue_url as string },
});

/**
 * An action item filed mid-meeting is saved then, not at close: the issue needs a row
 * to hang on. Unique (meeting_id, text) makes close's later save of the same item a no-op.
 */
export async function ensureActionItem(
  pool: Pool,
  meetingId: string,
  item: { text: string; owner?: string | null; segmentIds: string[] },
): Promise<MeetingActionItem> {
  await pool.query(
    `insert into action_items (org_id, meeting_id, text, owner, segment_ids)
     select org_id, id, $2, $3, $4 from meetings where id = $1
     on conflict (meeting_id, text) do nothing`,
    [meetingId, item.text, item.owner ?? null, item.segmentIds],
  );
  const { rows } = await pool.query(
    `select id, text, owner, segment_ids, issue_number, issue_url
       from action_items where meeting_id = $1 and text = $2`,
    [meetingId, item.text],
  );
  return toItem(rows[0]);
}

export async function setIssue(pool: Pool, id: string, number: number, url: string): Promise<void> {
  await pool.query('update action_items set issue_number = $2, issue_url = $3 where id = $1', [id, number, url]);
}

export async function meetingActionItems(pool: Pool, meetingId: string): Promise<MeetingActionItem[]> {
  const { rows } = await pool.query(
    `select id, text, owner, segment_ids, issue_number, issue_url
       from action_items where meeting_id = $1 order by created_at`,
    [meetingId],
  );
  return rows.map(toItem);
}
