import type { Pool } from 'pg';
import {
  MAX_MEETINGS,
  byType,
  completionRate,
  fillWeeks,
  topSpeakers,
  wholeMinutes,
  type MeetingAnalytics,
  type MeetingStat,
  type TeamAnalytics,
  type WeekRow,
} from '../analytics/compute.js';
import { readAgenda } from './briefs.js';

/** Words in one transcript line. */
const WORDS = `case when btrim(t.text, E' \\t\\r\\n') = '' then 0
       else array_length(regexp_split_to_array(btrim(t.text, E' \\t\\r\\n'), '\\s+'), 1) end`;

const WINDOW = `m.org_id = $1 and m.created_at >= (current_date - ($2::int - 1))`;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const num = (v: unknown): number => Number(v ?? 0);

export async function readTeamAnalytics(pool: Pool, orgId: string, days: number): Promise<TeamAnalytics> {
  const range = await pool.query<{ from: string; to: string }>(
    `select (current_date - ($1::int - 1))::text as "from", current_date::text as "to"`,
    [days],
  );
  const { from, to } = range.rows[0]!;

  const [meetingRows, items, speakerRows, topicRows] = await Promise.all([
    pool.query(
      `select m.id, m.title, m.type, m.created_at,
              date_trunc('week', m.created_at)::date::text as week_start,
              extract(epoch from coalesce(m.closed_at,
                (select max(t.ts) from transcript_segments t where t.meeting_id = m.id and t.is_final))
                - m.created_at) as seconds,
              (select count(*) from decisions d where d.meeting_id = m.id) as decisions,
              (select count(*) from action_items a where a.meeting_id = m.id) as action_items,
              (select count(*) from memory_conflicts c where c.meeting_id = m.id) as conflicts,
              coalesce(w.speakers, 0) as speakers,
              coalesce(w.top_words, 0) as top_words,
              coalesce(w.all_words, 0) as all_words
         from meetings m
         left join lateral (
           select count(*) as speakers, max(words) as top_words, sum(words) as all_words
             from (select coalesce(t.speaker, 'Unknown') as speaker, sum(${WORDS}) as words
                     from transcript_segments t
                    where t.meeting_id = m.id and t.is_final
                    group by 1
                   having sum(${WORDS}) > 0) per
         ) w on true
        where ${WINDOW}
        order by m.created_at desc`,
      [orgId, days],
    ),
    pool.query(
      `select count(*) as total,
              count(*) filter (where a.status = 'open') as open,
              count(*) filter (where a.status = 'done') as done,
              count(*) filter (where a.status = 'open' and a.due < current_date) as overdue
         from action_items a join meetings m on m.id = a.meeting_id
        where ${WINDOW}`,
      [orgId, days],
    ),
    pool.query(
      `select coalesce(t.speaker, 'Unknown') as speaker,
              sum(${WORDS}) as words,
              count(distinct t.meeting_id) as meetings
         from transcript_segments t join meetings m on m.id = t.meeting_id
        where ${WINDOW} and t.is_final
        group by 1
       having sum(${WORDS}) > 0`,
      [orgId, days],
    ),
    pool.query(
      `select e.type, e.canonical_value as value, count(distinct e.meeting_id) as meetings
         from entities e join meetings m on m.id = e.meeting_id
        where ${WINDOW}
        group by e.type, e.canonical_value
       having count(distinct e.meeting_id) >= 2
        order by meetings desc, e.canonical_value asc, e.type asc
        limit 10`,
      [orgId, days],
    ),
  ]);

  const all: MeetingStat[] = meetingRows.rows.map((r) => {
    const allWords = num(r.all_words);
    return {
      id: r.id,
      title: r.title,
      type: r.type,
      startedAt: new Date(r.created_at).toISOString(),
      minutes: wholeMinutes(r.seconds === null ? null : Number(r.seconds)),
      speakers: num(r.speakers),
      decisions: num(r.decisions),
      actionItems: num(r.action_items),
      conflicts: num(r.conflicts),
      topSpeakerShare: allWords === 0 ? null : num(r.top_words) / allWords,
    };
  });

  const weeks = new Map<string, WeekRow>();
  for (const [i, m] of all.entries()) {
    const weekStart: string = meetingRows.rows[i].week_start;
    const w = weeks.get(weekStart) ?? { weekStart, meetings: 0, decisions: 0, conflicts: 0 };
    w.meetings += 1;
    w.decisions += m.decisions;
    w.conflicts += m.conflicts;
    weeks.set(weekStart, w);
  }

  const a = items.rows[0] ?? {};
  const actionItems = { total: num(a.total), open: num(a.open), done: num(a.done), overdue: num(a.overdue) };

  return {
    days,
    from,
    to,
    totals: {
      meetings: all.length,
      minutes: all.reduce((sum, m) => sum + m.minutes, 0),
      decisions: all.reduce((sum, m) => sum + m.decisions, 0),
      conflicts: all.reduce((sum, m) => sum + m.conflicts, 0),
      actionItems,
    },
    completionRate: completionRate(actionItems.done, actionItems.total),
    byWeek: fillWeeks([...weeks.values()], from, to),
    byType: byType(all.map((m) => m.type)),
    speakers: topSpeakers(
      speakerRows.rows.map((r) => ({ speaker: r.speaker, words: num(r.words), meetings: num(r.meetings) })),
    ),
    topics: topicRows.rows.map((r) => ({ type: r.type, value: r.value, meetings: num(r.meetings) })),
    meetings: all.slice(0, MAX_MEETINGS),
  };
}

export async function readMeetingAnalytics(pool: Pool, meetingId: string): Promise<MeetingAnalytics | null> {
  if (!UUID.test(meetingId)) return null;
  const head = await pool.query(
    `select extract(epoch from coalesce(m.closed_at,
              (select max(t.ts) from transcript_segments t where t.meeting_id = m.id and t.is_final))
              - m.created_at) as seconds,
            (select count(*) from decisions d where d.meeting_id = m.id) as decisions,
            (select count(*) from memory_conflicts c where c.meeting_id = m.id) as conflicts,
            (select count(*) from action_items a where a.meeting_id = m.id) as total,
            (select count(*) from action_items a where a.meeting_id = m.id and a.status = 'open') as open,
            (select count(*) from action_items a where a.meeting_id = m.id and a.status = 'done') as done
       from meetings m where m.id = $1`,
    [meetingId],
  );
  const h = head.rows[0];
  if (h === undefined) return null;

  const { rows } = await pool.query(
    `select coalesce(t.speaker, 'Unknown') as speaker, sum(${WORDS}) as words, count(*) as lines
       from transcript_segments t
      where t.meeting_id = $1 and t.is_final and (${WORDS}) > 0
      group by 1`,
    [meetingId],
  );
  const total = rows.reduce((sum, r) => sum + num(r.words), 0);
  const speakers = rows
    .map((r) => ({
      speaker: r.speaker as string,
      words: num(r.words),
      share: total === 0 ? 0 : num(r.words) / total,
      lines: num(r.lines),
    }))
    .sort((a, b) => b.words - a.words || (a.speaker < b.speaker ? -1 : a.speaker > b.speaker ? 1 : 0));

  const agenda = await readAgenda(pool, meetingId);
  return {
    meetingId,
    minutes: wholeMinutes(h.seconds === null ? null : Number(h.seconds)),
    speakers,
    decisions: num(h.decisions),
    actionItems: { total: num(h.total), open: num(h.open), done: num(h.done) },
    conflicts: num(h.conflicts),
    agenda:
      agenda.length === 0
        ? null
        : {
            total: agenda.length,
            pending: agenda.filter((i) => i.status === 'pending').length,
            discussed: agenda.filter((i) => i.status === 'discussed').length,
            decided: agenda.filter((i) => i.status === 'decided').length,
          },
  };
}
