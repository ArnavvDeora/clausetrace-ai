import type { Pool } from 'pg';
import type { IncidentState } from '@clausetrace/shared';

export interface StateChange {
  state: IncidentState;
  since: string;
  actor: string | null;
  /** False when the meeting was already in that state — the caller broadcasts nothing. */
  changed: boolean;
}

export interface StateTransition {
  state: IncidentState;
  actor: string | null;
  at: string;
}

const iso = (value: string | Date): string => new Date(value).toISOString();

/**
 * Every transition is allowed, including backwards. The stepper's order is a
 * narrative, not a constraint: a fix that does not hold sends the room back to
 * INVESTIGATING, and a commander who has to fight the UI about it stops updating the
 * state at all — at which point every number the study derives from it is fiction.
 */
export async function setIncidentState(
  pool: Pool,
  meetingId: string,
  state: IncidentState,
  actor: string | null,
): Promise<StateChange> {
  const client = await pool.connect();
  try {
    await client.query('begin');

    // Locked for the duration: two commanders clicking at once must not both see the
    // old state and both write a transition.
    const { rows } = await client.query<{ state: IncidentState }>(
      'select state from meetings where id = $1 for update',
      [meetingId],
    );
    const existing = rows[0];
    if (!existing) {
      await client.query('rollback');
      throw new Error(`no such meeting: ${meetingId}`);
    }

    if (existing.state === state) {
      await client.query('rollback');
      const unchanged = await currentState(pool, meetingId);
      return { ...unchanged!, changed: false };
    }

    await client.query('update meetings set state = $2 where id = $1', [meetingId, state]);
    const { rows: written } = await client.query<{ at: string }>(
      `insert into incident_state_transitions (meeting_id, state, actor)
       values ($1, $2, $3) returning at`,
      [meetingId, state, actor],
    );
    await client.query('commit');

    return { state, since: iso(written[0]!.at), actor, changed: true };
  } catch (err) {
    await client.query('rollback').catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

/**
 * `since` falls back to the meeting's creation time: a meeting that has never
 * transitioned has been DETECTED since it was created, which is true and needs no
 * backfill for the meetings that predate the ledger.
 */
export async function currentState(pool: Pool, meetingId: string): Promise<StateChange | null> {
  const { rows } = await pool.query<{
    state: IncidentState;
    created_at: string;
    at: string | null;
    actor: string | null;
  }>(
    `select i.state, i.created_at, t.at, t.actor
       from meetings i
       left join lateral (
         select at, actor from incident_state_transitions
          where meeting_id = i.id
          order by at desc, id desc
          limit 1
       ) t on true
      where i.id = $1`,
    [meetingId],
  );

  const row = rows[0];
  if (!row) return null;

  return {
    state: row.state,
    since: iso(row.at ?? row.created_at),
    actor: row.actor,
    changed: false,
  };
}

/** Oldest first, which is the order the MTTR study reads time-in-state from. */
export async function stateHistory(pool: Pool, meetingId: string): Promise<StateTransition[]> {
  const { rows } = await pool.query<{ state: IncidentState; actor: string | null; at: string }>(
    `select state, actor, at from incident_state_transitions
      where meeting_id = $1 order by at asc, id asc`,
    [meetingId],
  );
  return rows.map((r) => ({ state: r.state, actor: r.actor, at: iso(r.at) }));
}
