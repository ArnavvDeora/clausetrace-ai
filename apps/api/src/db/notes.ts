import type { Pool } from 'pg';
import type { MeetingNotes } from '@clausetrace/shared';
import { syncMeetingTasks, type TaskSync } from './tasks.js';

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

/** The `where` makes a late, slower update a no-op; the result says whether it stored. */
export async function saveNotes(
  pool: Pool,
  meetingId: string,
  version: number,
  notes: MeetingNotes,
): Promise<boolean> {
  const r = await pool.query(
    `insert into meeting_notes (meeting_id, version, notes) values ($1, $2, $3::jsonb)
     on conflict (meeting_id) do update
       set version = excluded.version, notes = excluded.notes, updated_at = now()
       where meeting_notes.version < excluded.version`,
    [meetingId, version, JSON.stringify(notes)],
  );
  return (r.rowCount ?? 0) > 0;
}

/**
 * The live save: store the version, and when it was stored on a meeting still open,
 * reconcile its bullets into tasks. A save landing after close only stores the notes:
 * the close pass has already settled the tasks and must not be undone (writer order).
 * Null when no sync ran. The sync is best-effort: the notes are stored by then, and a failing
 * sync must not make the notes engine skip its broadcasts, so it is logged, not thrown.
 */
export async function saveLiveNotes(
  pool: Pool,
  meetingId: string,
  version: number,
  notes: MeetingNotes,
): Promise<TaskSync | null> {
  if (!(await saveNotes(pool, meetingId, version, notes))) return null;
  try {
    const { rows } = await pool.query<{ closed_at: Date | null }>('select closed_at from meetings where id = $1', [meetingId]);
    if (rows[0] === undefined || rows[0].closed_at !== null) return null;
    return await syncMeetingTasks(pool, meetingId, notes.action_items ?? [], { final: false });
  } catch (err) {
    console.error(JSON.stringify({ msg: 'task sync failed', meetingId, version }), err);
    return null;
  }
}

/** Run at close. Decisions are unique per (meeting_id, text); action items reconcile into tasks by notes_key (final pass, orphans removed), so a redelivered close changes nothing. */
export async function saveOutcomes(
  pool: Pool,
  meetingId: string,
): Promise<{ decisions: number; actionItems: number; tasks: TaskSync | null }> {
  const stored = await readNotes(pool, meetingId);
  if (stored === null) return { decisions: 0, actionItems: 0, tasks: null };
  let decisions = 0;
  for (const d of stored.notes.decisions ?? []) {
    const r = await pool.query(
      `insert into decisions (org_id, meeting_id, text, segment_ids)
       select org_id, id, $2, $3 from meetings where id = $1
       on conflict (meeting_id, text) do nothing`,
      [meetingId, d.text, d.segmentIds],
    );
    decisions += r.rowCount ?? 0;
  }
  // Action items are tasks: the same reconcile the live notes use, with orphan cleanup
  // (stage 2 plan, Decisions 4 and 7). The voice-ticket twin rule lives in pairBullets.
  const tasks = await syncMeetingTasks(pool, meetingId, stored.notes.action_items ?? [], { final: true });
  return { decisions, actionItems: tasks.created, tasks };
}
