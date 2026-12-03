import type { Pool } from 'pg';
import { getMeeting } from '../db/meetings.js';
import { readSegmentsAfter } from '../db/segments.js';
import { suggestTerms } from '../db/glossary-terms.js';
import type { DocumentIngest } from '../documents/ingest.js';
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

/**
 * Upload answers first; the glossary catches up. A new document's terms are suggested
 * in the background, and a failure there is logged, never surfaced as a failed upload.
 */
export function withSuggestions(
  ingest: DocumentIngest,
  suggest: (orgId: string, documentId: string) => Promise<unknown>,
  onError: (err: unknown) => void,
): DocumentIngest {
  return {
    async ingest(orgId, filename, bytes, kind) {
      const result = await ingest.ingest(orgId, filename, bytes, kind);
      if (result.created) void suggest(orgId, result.document.id).catch(onError);
      return result;
    },
  };
}
