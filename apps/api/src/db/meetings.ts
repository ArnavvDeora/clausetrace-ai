import type { Pool } from 'pg';
import type { IncidentState } from '@clausetrace/shared';
import type { PlaybookId } from '@clausetrace/playbooks';

export interface MeetingRow {
  id: string;
  orgId: string;
  title: string;
  severity: string;
  state: IncidentState;
  type: PlaybookId;
  typeSource: 'ai' | 'user';
  channelId: string | null;
  createdAt: string;
  closedAt: string | null;
}

export async function createOrg(pool: Pool, name: string): Promise<string> {
  const { rows } = await pool.query<{ id: string }>(
    'insert into orgs (name) values ($1) returning id',
    [name],
  );
  return rows[0]!.id;
}

/**
 * The org with this name, created on first use. Memory is scoped to an org, so a demo
 * or a bot that minted a fresh org per run would never see its own earlier meetings.
 */
export async function ensureOrg(pool: Pool, name: string): Promise<string> {
  const { rows } = await pool.query<{ id: string }>(
    'select id from orgs where name = $1 order by created_at limit 1',
    [name],
  );
  return rows[0]?.id ?? createOrg(pool, name);
}

export async function createMeeting(
  pool: Pool,
  input: {
    orgId: string;
    title: string;
    severity: string;
    channelId?: string | null;
    type?: PlaybookId;
  },
): Promise<string> {
  // A type given up front was chosen by a person; without one the column defaults
  // stand, and the classifier decides once it has heard the meeting.
  const { rows } = await pool.query<{ id: string }>(
    input.type === undefined
      ? `insert into meetings (org_id, title, severity, channel_id)
         values ($1,$2,$3,$4) returning id`
      : `insert into meetings (org_id, title, severity, channel_id, type, type_source)
         values ($1,$2,$3,$4,$5,'user') returning id`,
    input.type === undefined
      ? [input.orgId, input.title, input.severity, input.channelId ?? null]
      : [input.orgId, input.title, input.severity, input.channelId ?? null, input.type],
  );
  return rows[0]!.id;
}

export async function getMeeting(pool: Pool, id: string): Promise<MeetingRow | null> {
  const { rows } = await pool.query(
    `select id, org_id, title, severity, state, type, type_source, channel_id,
            created_at, closed_at
       from meetings where id = $1`,
    [id],
  );
  const r = rows[0];
  if (!r) return null;
  return {
    id: r.id,
    orgId: r.org_id,
    title: r.title,
    severity: r.severity,
    state: r.state,
    type: r.type,
    typeSource: r.type_source,
    channelId: r.channel_id,
    createdAt: new Date(r.created_at).toISOString(),
    closedAt: r.closed_at === null ? null : new Date(r.closed_at).toISOString(),
  };
}

export async function setConsentMessageId(
  pool: Pool,
  meetingId: string,
  messageId: string,
): Promise<void> {
  await pool.query('update meetings set consent_message_id = $2 where id = $1', [
    meetingId,
    messageId,
  ]);
}

/** Removes a meeting that was created a moment ago and never announced; what hangs off it goes with it. */
export async function discardMeeting(pool: Pool, meetingId: string, orgId: string): Promise<void> {
  await pool.query('delete from meetings where id = $1 and org_id = $2', [meetingId, orgId]);
}

/**
 * Closes an open meeting. The `closed_at is null` guard makes this idempotent-safe:
 * a second call affects no rows and returns null, which the endpoint maps to 409.
 */
export async function closeMeeting(
  pool: Pool,
  meetingId: string,
): Promise<{ mttrSeconds: number; closedAt: string } | null> {
  const { rows } = await pool.query<{ mttr_seconds: number; closed_at: Date | string }>(
    `update meetings
        set state = 'RESOLVED',
            closed_at = now(),
            mttr_seconds = greatest(0, extract(epoch from (now() - created_at))::int)
      where id = $1 and closed_at is null
      returning mttr_seconds, closed_at`,
    [meetingId],
  );
  const r = rows[0];
  return r ? { mttrSeconds: r.mttr_seconds, closedAt: new Date(r.closed_at).toISOString() } : null;
}

/**
 * Live meetings nobody is talking in any more: no final line for `quietMs`, or no line
 * at all `emptyMs` after they opened. Only meetings opened in the last `withinMs`, so a
 * first run on a long-lived database does not close (and summarise) months of history.
 */
export async function idleMeetings(
  pool: Pool,
  opts: { quietMs: number; emptyMs: number; withinMs: number },
): Promise<Array<{ id: string; lastLineAt: string | null; createdAt: string }>> {
  const { rows } = await pool.query<{ id: string; last_line: Date | null; created_at: Date }>(
    `select m.id, max(s.created_at) as last_line, m.created_at
       from meetings m
       left join transcript_segments s on s.meeting_id = m.id and s.is_final
      where m.closed_at is null
        and m.created_at > now() - make_interval(secs => $3::double precision / 1000)
      group by m.id, m.created_at
     having (max(s.created_at) is null
             and m.created_at < now() - make_interval(secs => $2::double precision / 1000))
         or max(s.created_at) < now() - make_interval(secs => $1::double precision / 1000)`,
    [opts.quietMs, opts.emptyMs, opts.withinMs],
  );
  return rows.map((r) => ({
    id: r.id,
    lastLineAt: r.last_line === null ? null : new Date(r.last_line).toISOString(),
    createdAt: new Date(r.created_at).toISOString(),
  }));
}

/** A person's choice is final: the classifier may only revise its own guesses. */
export async function setMeetingType(
  pool: Pool,
  id: string,
  type: PlaybookId,
  source: 'ai' | 'user',
  confidence: number | null,
): Promise<boolean> {
  const { rowCount } = await pool.query(
    source === 'user'
      ? `update meetings set type = $2, type_source = 'user', type_confidence = null where id = $1`
      : `update meetings set type = $2, type_source = 'ai', type_confidence = $3
          where id = $1 and type_source = 'ai'`,
    source === 'user' ? [id, type] : [id, type, confidence],
  );
  return (rowCount ?? 0) > 0;
}

export interface MeetingListItem {
  id: string;
  title: string;
  type: PlaybookId;
  createdAt: string;
  closedAt: string | null;
  /** The first sentence of its summary or post-mortem; null until one is written. */
  summary: string | null;
  /** What the meeting amounted to, as a card can say it at a glance. */
  decisions: number;
  actionItems: number;
  conflicts: number;
  /** Who spoke, in the order they first did; at most five, for a row of faces. */
  speakers: string[];
}

/** The first sentence is what a list can carry; the rest is one click away. */
function firstSentence(text: string | null): string | null {
  if (text === null) return null;
  return (text.match(/^.*?[.!?](\s|$)/)?.[0] ?? text).trim();
}

export async function listMeetings(
  pool: Pool,
  orgId: string,
  limit = 20,
): Promise<MeetingListItem[]> {
  const { rows } = await pool.query(
    `select m.id, m.title, m.type, m.created_at, m.closed_at,
            coalesce(s.summary, p.summary) as summary,
            (select count(*) from decisions d where d.meeting_id = m.id) as decisions,
            (select count(*) from tasks a where a.meeting_id = m.id) as action_items,
            (select count(*) from memory_conflicts c where c.meeting_id = m.id) as conflicts,
            (select coalesce(array_agg(x.speaker order by x.first_said), '{}')
               from (select t.speaker, min(t.ts) as first_said
                       from transcript_segments t
                      where t.meeting_id = m.id and t.speaker is not null and t.is_final
                      group by t.speaker
                      order by min(t.ts)
                      limit 5) x) as speakers
       from meetings m
       left join meeting_summaries s on s.meeting_id = m.id
       left join postmortems p on p.meeting_id = m.id
      where m.org_id = $1
      order by m.created_at desc
      limit $2`,
    [orgId, limit],
  );
  return rows.map((r) => ({
    id: r.id as string,
    title: r.title as string,
    type: r.type as PlaybookId,
    createdAt: new Date(r.created_at).toISOString(),
    closedAt: r.closed_at === null ? null : new Date(r.closed_at).toISOString(),
    summary: firstSentence(r.summary as string | null),
    decisions: Number(r.decisions),
    actionItems: Number(r.action_items),
    conflicts: Number(r.conflicts),
    speakers: (r.speakers as string[] | null) ?? [],
  }));
}

/**
 * Replaces the title only if it is still `from`: a person who renamed the meeting while
 * the notes were thinking keeps their name for it.
 */
export async function setTitleIfUnchanged(pool: Pool, meetingId: string, from: string, to: string): Promise<boolean> {
  const { rowCount } = await pool.query('update meetings set title = $3 where id = $1 and title = $2', [
    meetingId,
    from,
    to,
  ]);
  return (rowCount ?? 0) > 0;
}

/** Open meetings opened in the last `withinMs`: what a restarted api resumes consuming. */
export async function openMeetingIds(pool: Pool, withinMs: number): Promise<string[]> {
  const { rows } = await pool.query<{ id: string }>(
    `select id from meetings
      where closed_at is null
        and created_at > now() - make_interval(secs => $1::double precision / 1000)
      order by created_at`,
    [withinMs],
  );
  return rows.map((r) => r.id);
}

/**
 * Open meetings older than `olderThanMs` with no final line for `quietMs`: left "Live"
 * by a crash or an old bug. Closed as stale, without a summary.
 */
export async function staleMeetings(
  pool: Pool,
  olderThanMs: number,
  quietMs: number,
  limit = 25,
): Promise<string[]> {
  const { rows } = await pool.query<{ id: string }>(
    `select m.id
       from meetings m
       left join transcript_segments s on s.meeting_id = m.id and s.is_final
      where m.closed_at is null
        and m.created_at <= now() - make_interval(secs => $1::double precision / 1000)
      group by m.id
     having max(s.created_at) is null
         or max(s.created_at) < now() - make_interval(secs => $2::double precision / 1000)
      order by m.created_at desc
      limit $3`,
    [olderThanMs, quietMs, limit],
  );
  return rows.map((r) => r.id);
}
