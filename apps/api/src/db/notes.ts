import type { Pool } from 'pg';
import type { MeetingNotes } from '@clausetrace/shared';
import { sameItem } from '../pipeline/similar.js';

export type { MeetingNotes };

export async function readNotes(
  pool: Pool,
  meetingId: string,
): Promise<{ version: number; notes: MeetingNotes } | null> {
  const { rows } = await pool.query<{ version: number; notes: MeetingNotes }>(
    'select version, notes from meeting_notes where meeting_id = $1',
    [meetingId],
  );
  return rows[0] ?? null;
}

/** The `where` makes a late, slower update a no-op instead of a step backwards. */
export async function saveNotes(
  pool: Pool,
  meetingId: string,
  version: number,
  notes: MeetingNotes,
): Promise<void> {
  await pool.query(
    `insert into meeting_notes (meeting_id, version, notes) values ($1, $2, $3::jsonb)
     on conflict (meeting_id) do update
       set version = excluded.version, notes = excluded.notes, updated_at = now()
       where meeting_notes.version < excluded.version`,
    [meetingId, version, JSON.stringify(notes)],
  );
}

/** Run at close. Unique (meeting_id, text) makes a redelivered close a no-op. */
export async function saveOutcomes(
  pool: Pool,
  meetingId: string,
): Promise<{ decisions: number; actionItems: number }> {
  const stored = await readNotes(pool, meetingId);
  if (stored === null) return { decisions: 0, actionItems: 0 };
  let decisions = 0;
  let actionItems = 0;
  for (const d of stored.notes.decisions ?? []) {
    const r = await pool.query(
      `insert into decisions (org_id, meeting_id, text, segment_ids)
       select org_id, id, $2, $3 from meetings where id = $1
       on conflict (meeting_id, text) do nothing`,
      [meetingId, d.text, d.segmentIds],
    );
    decisions += r.rowCount ?? 0;
  }
  // Items already filed by voice during the meeting (they carry the issue link). The
  // notes' bullet for the same work joins that row instead of becoming a second open
  // item (final review I4): same cited lines, or the same item by the strict rule.
  const { rows: filed } = await pool.query<{ id: string; text: string; segment_ids: string[] }>(
    `select id, text, segment_ids from action_items
      where meeting_id = $1 and issue_number is not null`,
    [meetingId],
  );
  const claimed = new Set<string>();
  for (const a of stored.notes.action_items ?? []) {
    const twin = filed.find(
      (f) =>
        !claimed.has(f.id) &&
        (f.text === a.text || f.segment_ids.some((id) => a.segmentIds.includes(id)) || sameItem(f.text, a.text)),
    );
    if (twin !== undefined) {
      claimed.add(twin.id);
      // The bullet's wording and owner, the row's issue. A wording another row already
      // has keeps the row's own text.
      await pool.query(
        `update action_items a
            set text = case when exists (
                         select 1 from action_items o where o.meeting_id = a.meeting_id and o.text = $2 and o.id <> a.id
                       ) then a.text else $2 end,
                owner = coalesce($3, a.owner),
                segment_ids = (select array(select distinct unnest(a.segment_ids || $4::text[])))
          where a.id = $1`,
        [twin.id, a.text, a.owner ?? null, a.segmentIds],
      );
      continue;
    }
    const r = await pool.query(
      `insert into action_items (org_id, meeting_id, text, owner, segment_ids)
       select org_id, id, $2, $3, $4 from meetings where id = $1
       on conflict (meeting_id, text) do nothing`,
      [meetingId, a.text, a.owner ?? null, a.segmentIds],
    );
    actionItems += r.rowCount ?? 0;
  }
  return { decisions, actionItems };
}
