import type { Pool } from 'pg';

export interface NoteBullet {
  text: string;
  segmentIds: string[];
  owner?: string | null;
}
export type MeetingNotes = Record<string, NoteBullet[]>;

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
  for (const a of stored.notes.action_items ?? []) {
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
