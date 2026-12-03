import type { Pool } from 'pg';
import type { ContradictionEvent, DocumentKind } from '@clausetrace/shared';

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

/** A stored conflict as the room saw it, minus the `seq` the replay assigns. */
export type StoredConflict = Omit<ContradictionEvent, 'seq'>;

/**
 * The conflicts a meeting raised, rebuilt into the cards the room saw. What was
 * contradicted is read back from its memory row, so restarting the api does not take
 * the warnings off the screen. A conflict whose source has since been removed went
 * with it (the foreign key cascades), as its card should.
 */
export async function conflictsForMeeting(pool: Pool, meetingId: string): Promise<StoredConflict[]> {
  const { rows } = await pool.query(
    `select c.meeting_id, c.decision, c.segment_ids, c.relation, c.reason,
            k.id as doc_id, k.title, k.created_at as doc_created_at, k.meeting_id as doc_meeting_id,
            k.source, k.root_cause, k.symptoms, doc.kind as doc_kind
       from memory_conflicts c
       join knowledge_docs k on k.id = c.against_doc_id
       left join documents doc on doc.id = k.document_id
      where c.meeting_id = $1
      order by c.created_at, c.id`,
    [meetingId],
  );
  return rows.map((r) => {
    const document = r.source === 'DOCUMENT';
    return {
      type: 'memory:contradiction' as const,
      meetingId: r.meeting_id as string,
      decision: r.decision as string,
      segmentIds: (r.segment_ids as string[] | null) ?? [],
      relation: r.relation as 'contradicts' | 'updates',
      reason: r.reason as string,
      previous: {
        docId: r.doc_id as string,
        title: (r.title as string | null) ?? '',
        date: new Date(r.doc_created_at as string).toISOString().slice(0, 10),
        meetingId: (r.doc_meeting_id as string | null) ?? null,
        kind: document ? ('document' as const) : ('decision' as const),
        locator: document ? (r.root_cause as string | null) || null : null,
        excerpt: document ? ((r.symptoms as string | null) ?? null) : null,
        docKind: document ? ((r.doc_kind as DocumentKind | null) ?? null) : null,
      },
    };
  });
}
