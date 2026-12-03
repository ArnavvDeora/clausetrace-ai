// apps/api/src/db/graph.ts
import type { Pool } from 'pg';
import type { GraphRows } from '../graph/build.js';

/** Everything the graph is drawn from, for one team and one window of time. */
export async function readGraphRows(pool: Pool, orgId: string, days: number): Promise<GraphRows> {
  const since = `now() - make_interval(days => $2::int)`;
  const [meetings, speakers, decisions, actions, documents, meetingMentions, documentMentions, conflicts] = await Promise.all([
    pool.query(
      `select m.id, m.title, m.created_at, s.summary
         from meetings m left join meeting_summaries s on s.meeting_id = m.id
        where m.org_id = $1 and m.created_at >= ${since}`,
      [orgId, days],
    ),
    pool.query(
      `select t.meeting_id, t.speaker, count(*)::int as lines
         from transcript_segments t join meetings m on m.id = t.meeting_id
        where m.org_id = $1 and m.created_at >= ${since} and t.speaker is not null and t.is_final
        group by t.meeting_id, t.speaker`,
      [orgId, days],
    ),
    pool.query(
      `select d.id, d.meeting_id, d.text, d.created_at,
              coalesce((select json_agg(json_build_object('speaker', t.speaker, 'text', t.text) order by t.seq)
                          from transcript_segments t
                         where t.meeting_id = d.meeting_id
                           and (t.id::text = any(d.segment_ids) or t.external_id = any(d.segment_ids))), '[]') as lines
         from decisions d
        where d.org_id = $1 and d.created_at >= ${since}`,
      [orgId, days],
    ),
    pool.query(
      `select t.id, t.meeting_id, t.title as text, coalesce(t.owner_text, u.name) as owner,
              case when t.status = 'done' then 'done' else 'open' end as status
         from tasks t left join users u on u.id = t.assignee_user_id
        where t.org_id = $1 and t.meeting_id is not null and t.created_at >= ${since}`,
      [orgId, days],
    ),
    pool.query(
      `select doc.id, doc.filename, doc.uploaded_at,
              coalesce((select json_agg(json_build_object('locator', k.root_cause, 'text', k.symptoms)
                                        order by split_part(k.source_url, '/', 4)::int)
                          from (select * from knowledge_docs where document_id = doc.id
                                 order by split_part(source_url, '/', 4)::int limit 3) k), '[]') as passages
         from documents doc where doc.org_id = $1`,
      [orgId],
    ),
    pool.query(
      `select distinct e.meeting_id, e.type::text as type, e.canonical_value
         from entities e join meetings m on m.id = e.meeting_id
        where m.org_id = $1 and m.created_at >= ${since}`,
      [orgId, days],
    ),
    pool.query(
      `select distinct k.document_id, de.type::text as type, de.canonical_value
         from doc_entities de join knowledge_docs k on k.id = de.doc_id
        where k.org_id = $1 and k.document_id is not null`,
      [orgId],
    ),
    pool.query(
      `select c.meeting_id, c.decision, c.relation, c.reason,
              k.source::text as against_source, k.meeting_id as against_meeting, k.resolution as against_decision,
              k.document_id as against_document, k.root_cause as against_locator, k.symptoms as against_text
         from memory_conflicts c join knowledge_docs k on k.id = c.against_doc_id
        where c.org_id = $1 and c.created_at >= ${since}`,
      [orgId, days],
    ),
  ]);

  return {
    meetings: meetings.rows.map((r) => ({ id: r.id, title: r.title, createdAt: new Date(r.created_at).toISOString(), summary: r.summary ?? null })),
    speakers: speakers.rows.map((r) => ({ meetingId: r.meeting_id, speaker: r.speaker, lines: r.lines })),
    decisions: decisions.rows.map((r) => ({ id: r.id, meetingId: r.meeting_id, text: r.text, createdAt: new Date(r.created_at).toISOString(), lines: r.lines })),
    actions: actions.rows.map((r) => ({ id: r.id, meetingId: r.meeting_id, text: r.text, owner: r.owner, status: r.status })),
    documents: documents.rows.map((r) => ({ id: r.id, filename: r.filename, uploadedAt: new Date(r.uploaded_at).toISOString(), passages: r.passages })),
    mentions: [
      ...meetingMentions.rows.map((r) => ({ from: { kind: 'meeting' as const, id: r.meeting_id }, type: r.type, value: r.canonical_value })),
      ...documentMentions.rows.map((r) => ({ from: { kind: 'document' as const, id: r.document_id }, type: r.type, value: r.canonical_value })),
    ],
    conflicts: conflicts.rows.flatMap<GraphRows['conflicts'][number]>((r) => {
      if (r.against_source === 'DOCUMENT' && r.against_document) {
        return [{ meetingId: r.meeting_id, decision: r.decision, relation: r.relation, reason: r.reason, against: { kind: 'document' as const, documentId: r.against_document, locator: r.against_locator, text: r.against_text } }];
      }
      if (r.against_source === 'DECISION' && r.against_meeting) {
        return [{ meetingId: r.meeting_id, decision: r.decision, relation: r.relation, reason: r.reason, against: { kind: 'decision' as const, meetingId: r.against_meeting, text: r.against_decision } }];
      }
      return [];
    }),
  };
}
