import type { Pool } from 'pg';
import type { AgendaItem } from '@clausetrace/shared';
import { capKeyterms } from '@clausetrace/nlp';
import { acceptedTerms } from './glossary-terms.js';

/**
 * Well under Deepgram's limits (100 keyterms, 500 tokens in all); the worker caps the
 * merged list again by count and by tokens.
 */
export const GLOSSARY_CAP = 40;
/** Values that are numbers, not vocabulary: boosting "60 seconds" helps nobody. */
export const NOT_VOCABULARY = ['QUANTITY', 'HTTP_STATUS', 'STACK_TRACE', 'FILE_PATH'];
/** An agenda item is boosted only when it is a term ("Razorpay webhook"), not a sentence. */
const MAX_AGENDA_WORDS = 3;

/**
 * The team's own vocabulary, boosted in Deepgram for a new meeting (CT-04): the agenda
 * first (what this meeting is about), then the entities the team has said most often in
 * earlier meetings and written in its documents. Empty for a new team, and that is fine:
 * the worker still has its built-in dictionary.
 */
export async function teamGlossary(
  pool: Pool,
  opts: { orgId: string; excludeMeetingId?: string; agenda?: AgendaItem[]; cap?: number },
): Promise<string[]> {
  const cap = opts.cap ?? GLOSSARY_CAP;
  const { rows } = await pool.query<{ term: string }>(
    `select term from (
       select e.canonical_value as term, count(*)::int as n
         from entities e
         join meetings m on m.id = e.meeting_id
        where m.org_id = $1 and ($2::uuid is null or m.id <> $2::uuid)
          and e.type::text <> all($4::text[])
        group by e.canonical_value
       union all
       select de.canonical_value as term, count(*)::int as n
         from doc_entities de
         join knowledge_docs d on d.id = de.doc_id
        where d.org_id = $1
          and de.type::text <> all($4::text[])
        group by de.canonical_value
     ) t
     group by term
     order by sum(n) desc, term
     limit $3`,
    [opts.orgId, opts.excludeMeetingId ?? null, cap * 2, NOT_VOCABULARY],
  );
  const agenda = agendaTerms(opts.agenda);
  return dedupeTerms([...agenda, ...rows.map((r) => r.term)], cap);
}

/** At most this many terms come from a meeting's attached documents. */
export const ATTACHED_TERMS = 20;

/** The vocabulary of the documents attached to a meeting, most frequent first (spec §4). */
export async function attachedDocumentTerms(pool: Pool, meetingId: string, cap = ATTACHED_TERMS): Promise<string[]> {
  const { rows } = await pool.query<{ term: string }>(
    `select de.canonical_value as term
       from meeting_documents md
       join documents d on d.id = md.document_id and d.org_id = md.org_id
       join knowledge_docs k on k.document_id = d.id
       join doc_entities de on de.doc_id = k.id
      where md.meeting_id = $1 and de.type::text <> all($3::text[])
      group by de.canonical_value
      order by count(*) desc, de.canonical_value
      limit $2`,
    [meetingId, cap, NOT_VOCABULARY],
  );
  return rows.map((r) => r.term);
}

/** An agenda item is boosted only when it is a term ("Razorpay webhook"), not a sentence. */
export function agendaTerms(agenda: AgendaItem[] = []): string[] {
  return agenda.map((a) => a.text).filter((t) => t.trim().split(/\s+/).length <= MAX_AGENDA_WORDS);
}

/**
 * What a meeting's stream is told to expect, in priority order (spec §3): this meeting's
 * agenda, the team's accepted glossary (most-used first), then the documents attached to this meeting, then the terms the team says
 * most. Cut by the worker's own rule (50 terms, 300 tokens), so the accepted glossary is
 * never pushed out by frequency terms and nothing here is dropped by the worker.
 */
export async function meetingKeyterms(
  pool: Pool,
  opts: { orgId: string; meetingId: string; agenda?: AgendaItem[] },
): Promise<string[]> {
  const [accepted, attached, frequent] = await Promise.all([
    acceptedTerms(pool, opts.orgId),
    attachedDocumentTerms(pool, opts.meetingId),
    teamGlossary(pool, { orgId: opts.orgId, excludeMeetingId: opts.meetingId }),
  ]);
  return capKeyterms([...agendaTerms(opts.agenda), ...accepted.map((a) => a.term), ...attached, ...frequent]);
}

/** Case-insensitive dedupe, short phrases only (a keyterm is a term, not a sentence). */
export function dedupeTerms(terms: string[], cap: number): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of terms) {
    const t = raw.trim();
    const key = t.toLowerCase();
    if (t === '' || t.length > 40 || seen.has(key)) continue;
    seen.add(key);
    out.push(t);
    if (out.length === cap) break;
  }
  return out;
}
