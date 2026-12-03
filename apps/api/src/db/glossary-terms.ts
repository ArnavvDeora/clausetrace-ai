import type { Pool } from 'pg';
import { capKeyterms } from '@clausetrace/nlp';

export type GlossaryStatus = 'suggested' | 'accepted' | 'dismissed';
export type GlossarySource = 'document' | 'meeting' | 'manual';

export interface GlossaryTerm {
  id: string;
  term: string;
  soundsLike: string[];
  status: GlossaryStatus;
  source: GlossarySource;
  uses: number;
  updatedAt: string;
}

/** Accepted terms sent as keyterms: Deepgram's limit as the worker applies it (spec §3). */
export const ACCEPTED_CAP = 50;
/** The worker drops a keyterm longer than this; so does the table. */
export const MAX_TERM_CHARS = 40;
export const MAX_SOUNDS_LIKE = 10;
export const MAX_SOUNDS_LIKE_CHARS = 60;
/** One document or meeting suggests at most this many terms. */
export const MAX_CANDIDATES = 30;
/** The page lists this many suggestions; the rest wait their turn. */
const SUGGESTED_SHOWN = 200;

const COLUMNS = `id, term, sounds_like, status::text as status, source::text as source, uses, updated_at`;

function toTerm(r: Record<string, unknown>): GlossaryTerm {
  return {
    id: r.id as string,
    term: r.term as string,
    soundsLike: (r.sounds_like as string[] | null) ?? [],
    status: r.status as GlossaryStatus,
    source: r.source as GlossarySource,
    uses: r.uses as number,
    updatedAt: (r.updated_at as Date).toISOString(),
  };
}

/** One spacing, 2–40 characters; null when it cannot be a term. */
export function cleanTerm(raw: string): string | null {
  const t = raw.trim().replace(/\s+/g, ' ');
  return t.length >= 2 && t.length <= MAX_TERM_CHARS ? t : null;
}

/**
 * Spellings worth a repair rule: at least 3 characters with a letter in them (a shorter
 * one is part of too many ordinary sentences), case-insensitively distinct, at most 10.
 */
export function cleanSoundsLike(raw: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const r of raw) {
    const s = r.trim().replace(/\s+/g, ' ');
    const key = s.toLowerCase();
    if (s.length < 3 || s.length > MAX_SOUNDS_LIKE_CHARS || !/\p{L}/u.test(s) || seen.has(key)) continue;
    seen.add(key);
    out.push(s);
    if (out.length === MAX_SOUNDS_LIKE) break;
  }
  return out;
}

/** The team's accepted vocabulary, most-used first (shared contract with Stage 4). */
export async function acceptedTerms(
  pool: Pool,
  orgId: string,
  cap = ACCEPTED_CAP,
): Promise<Array<{ term: string; soundsLike: string[]; uses: number }>> {
  const { rows } = await pool.query<{ term: string; sounds_like: string[]; uses: number }>(
    `select term, sounds_like, uses from glossary_terms
      where org_id = $1 and status = 'accepted'
      order by uses desc, lower(term)
      limit $2`,
    [orgId, cap],
  );
  return rows.map((r) => ({ term: r.term, soundsLike: r.sounds_like, uses: r.uses }));
}

/**
 * New candidates become `suggested`; a term the team already has (in any status) only
 * gains a use. A suggestion never changes a status: dismissed stays dismissed.
 * Returns how many terms were new.
 */
export async function suggestTerms(
  pool: Pool,
  orgId: string,
  candidates: string[],
  source: 'document' | 'meeting',
): Promise<number> {
  const seen = new Set<string>();
  const terms: string[] = [];
  for (const c of candidates) {
    const t = cleanTerm(c);
    if (t === null || seen.has(t.toLowerCase())) continue;
    seen.add(t.toLowerCase());
    terms.push(t);
    if (terms.length === MAX_CANDIDATES) break;
  }
  if (terms.length === 0) return 0;
  const { rows } = await pool.query<{ inserted: boolean }>(
    `insert into glossary_terms (org_id, term, status, source)
     select $1, t, 'suggested', $3::glossary_source from unnest($2::text[]) as t
     on conflict (org_id, lower(term)) do update set uses = glossary_terms.uses + 1
     returning (xmax = 0) as inserted`,
    [orgId, terms, source],
  );
  return rows.filter((r) => r.inserted).length;
}

export async function listGlossary(
  pool: Pool,
  orgId: string,
): Promise<{ suggested: GlossaryTerm[]; accepted: GlossaryTerm[] }> {
  const [suggested, accepted] = await Promise.all([
    pool.query(
      `select ${COLUMNS} from glossary_terms where org_id = $1 and status = 'suggested'
        order by uses desc, lower(term) limit $2`,
      [orgId, SUGGESTED_SHOWN],
    ),
    pool.query(
      `select ${COLUMNS} from glossary_terms where org_id = $1 and status = 'accepted'
        order by uses desc, lower(term)`,
      [orgId],
    ),
  ]);
  return { suggested: suggested.rows.map(toTerm), accepted: accepted.rows.map(toTerm) };
}

/**
 * Typed in by a person: accepted at once. A term already there is accepted, not doubled.
 * The unique index does not trim, so the term is cleaned here; a term that cannot be one throws.
 */
export async function addTerm(
  pool: Pool,
  orgId: string,
  input: { term: string; soundsLike: string[]; createdBy: string | null },
): Promise<{ term: GlossaryTerm; created: boolean }> {
  const term = cleanTerm(input.term);
  if (term === null) throw new Error('invalid glossary term');
  const { rows } = await pool.query(
    `insert into glossary_terms (org_id, term, sounds_like, status, source, created_by)
     values ($1, $2, $3, 'accepted', 'manual', $4)
     on conflict (org_id, lower(term)) do update
       set status = 'accepted',
           sounds_like = case when cardinality(excluded.sounds_like) > 0
                              then excluded.sounds_like else glossary_terms.sounds_like end,
           updated_at = now()
     returning ${COLUMNS}, (xmax = 0) as inserted`,
    [orgId, term, cleanSoundsLike(input.soundsLike), input.createdBy],
  );
  return { term: toTerm(rows[0]), created: rows[0].inserted === true };
}

/** Another team's id is "not there" (null); renaming onto an existing term is 'duplicate'. */
export async function updateTerm(
  pool: Pool,
  orgId: string,
  id: string,
  patch: { term?: string; soundsLike?: string[]; status?: GlossaryStatus },
): Promise<GlossaryTerm | null | 'duplicate'> {
  let term: string | null = null;
  if (patch.term !== undefined) {
    term = cleanTerm(patch.term);
    if (term === null) throw new Error('invalid glossary term');
  }
  try {
    const { rows } = await pool.query(
      `update glossary_terms
          set term = coalesce($3, term),
              sounds_like = coalesce($4::text[], sounds_like),
              status = coalesce($5::glossary_status, status),
              updated_at = now()
        where id = $1 and org_id = $2
        returning ${COLUMNS}`,
      [
        id,
        orgId,
        term,
        patch.soundsLike === undefined ? null : cleanSoundsLike(patch.soundsLike),
        patch.status ?? null,
      ],
    );
    return rows[0] === undefined ? null : toTerm(rows[0]);
  } catch (err) {
    if ((err as { code?: string }).code === '23505') return 'duplicate';
    throw err;
  }
}

/** Which accepted terms (already in uses order) fit under the keyterm cap; the page names the rest. */
export function markSent<T extends { term: string }>(accepted: T[]): Array<T & { sent: boolean }> {
  const sent = new Set(capKeyterms(accepted.map((a) => a.term)).map((t) => t.toLowerCase()));
  return accepted.map((a) => ({ ...a, sent: sent.has(a.term.toLowerCase()) }));
}
