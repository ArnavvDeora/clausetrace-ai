import type { Pool } from 'pg';

export interface ConflictWrite {
  orgId: string;
  meetingId: string;
  decision: string;
  segmentIds: string[];
  relation: 'contradicts' | 'updates';
  reason: string;
  againstDocId: string;
}

/** A conflict outlives the meeting that raised it: the graph and the history read it here. */
export async function recordConflict(pool: Pool, c: ConflictWrite): Promise<void> {
  await pool.query(
    `insert into memory_conflicts (org_id, meeting_id, decision, segment_ids, relation, reason, against_doc_id)
     values ($1, $2, $3, $4, $5, $6, $7)
     on conflict (meeting_id, decision, against_doc_id) do nothing`,
    [c.orgId, c.meetingId, c.decision, c.segmentIds, c.relation, c.reason, c.againstDocId],
  );
}

export async function conflictsForMeeting(
  pool: Pool,
  meetingId: string,
): Promise<Array<{ decision: string; relation: string; reason: string; againstDocId: string }>> {
  const { rows } = await pool.query(
    `select decision, relation, reason, against_doc_id from memory_conflicts
      where meeting_id = $1 order by created_at`,
    [meetingId],
  );
  return rows.map((r) => ({
    decision: r.decision as string,
    relation: r.relation as string,
    reason: r.reason as string,
    againstDocId: r.against_doc_id as string,
  }));
}
