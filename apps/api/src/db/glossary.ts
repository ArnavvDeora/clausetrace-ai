import type { Pool } from 'pg';
import type { AgendaItem } from '@clausetrace/shared';

/** Deepgram's keyterm ceiling, shared with the worker's own cap. */
export const GLOSSARY_CAP = 100;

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
        group by e.canonical_value
       union all
       select de.canonical_value as term, count(*)::int as n
         from doc_entities de
         join knowledge_docs d on d.id = de.doc_id
        where d.org_id = $1
        group by de.canonical_value
     ) t
     group by term
     order by sum(n) desc, term
     limit $3`,
    [opts.orgId, opts.excludeMeetingId ?? null, cap * 2],
  );
  const agenda = (opts.agenda ?? []).map((a) => a.text);
  return dedupeTerms([...agenda, ...rows.map((r) => r.term)], cap);
}

/** Case-insensitive dedupe, short phrases only (a keyterm is a term, not a sentence). */
export function dedupeTerms(terms: string[], cap: number): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of terms) {
    const t = raw.trim();
    const key = t.toLowerCase();
    if (t === '' || t.length > 60 || seen.has(key)) continue;
    seen.add(key);
    out.push(t);
    if (out.length === cap) break;
  }
  return out;
}
