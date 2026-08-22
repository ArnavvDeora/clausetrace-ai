import type { Pool } from 'pg';

/** The kinds the analysis knows how to read. Anything else is a typo that would
 *  silently never be counted, so it is refused at the boundary. */
export const STUDY_EVENT_KINDS = [
  'session_started',
  'search_issued',
  'match_opened',
  'answer_given',
] as const;
export type StudyEventKind = (typeof STUDY_EVENT_KINDS)[number];

export const STUDY_CONDITIONS = ['control', 'treatment'] as const;

export async function createStudySession(
  pool: Pool,
  input: { participant: string; condition: string; scenario: string },
): Promise<string> {
  const client = await pool.connect();
  try {
    await client.query('begin');
    const { rows } = await client.query<{ id: string }>(
      `insert into study_sessions (participant, condition, scenario)
       values ($1, $2, $3) returning id`,
      [input.participant, input.condition, input.scenario],
    );
    const id = rows[0]!.id;
    // The clock starts in the log, in the same transaction as the session, so a
    // session can never exist without the event the analysis measures from.
    await client.query(`insert into study_events (session_id, kind) values ($1, 'session_started')`, [
      id,
    ]);
    await client.query('commit');
    return id;
  } catch (err) {
    await client.query('rollback').catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

export async function recordStudyEvent(
  pool: Pool,
  sessionId: string,
  kind: StudyEventKind,
  payload: string | null,
): Promise<boolean> {
  const { rows } = await pool.query('select 1 from study_sessions where id = $1', [sessionId]);
  if (rows.length === 0) return false;

  await pool.query('insert into study_events (session_id, kind, payload) values ($1, $2, $3)', [
    sessionId,
    kind,
    payload,
  ]);
  return true;
}

export async function finishStudySession(
  pool: Pool,
  sessionId: string,
  input: { confidence: number | null; susScore: number | null },
): Promise<boolean> {
  const { rowCount } = await pool.query(
    `update study_sessions
        set finished_at = now(), confidence = $2, sus_score = $3
      where id = $1`,
    [sessionId, input.confidence, input.susScore],
  );
  return (rowCount ?? 0) > 0;
}
