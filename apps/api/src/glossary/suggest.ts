import type { Pool } from 'pg';
import { getMeeting } from '../db/meetings.js';
import { readSegmentsAfter } from '../db/segments.js';
import { suggestTerms } from '../db/glossary-terms.js';
import { glossaryCandidates } from './candidates.js';

/** A document's passages, in order, as one text; its terms become suggestions. */
export async function suggestFromDocument(pool: Pool, orgId: string, documentId: string): Promise<number> {
  const { rows } = await pool.query<{ text: string }>(
    `select symptoms as text from knowledge_docs
      where document_id = $1 and org_id = $2
      order by split_part(source_url, '/', 4)::int`,
    [documentId, orgId],
  );
  return suggestTerms(pool, orgId, glossaryCandidates(rows.map((r) => r.text).join('\n')), 'document');
}

/** A closed meeting's final (already repaired) lines; interim lines were never said for sure. */
export async function suggestFromMeeting(pool: Pool, meetingId: string): Promise<number> {
  const meeting = await getMeeting(pool, meetingId);
  if (meeting === null) return 0;
  const rows = await readSegmentsAfter(pool, meetingId, null, 5000);
  const text = rows.filter((r) => r.isFinal).map((r) => r.text).join('\n');
  return suggestTerms(pool, meeting.orgId, glossaryCandidates(text), 'meeting');
}
